import { initDb } from './db.js';

// ---------- constants & helpers ----------
const DEFAULTS = {
  mode: 'classic', duration: 30, headStart: 5, pingMin: 3, pingMax: 7,
  circleStart: 400, shrink: 25, circleMin: 75, warnSec: 30, near1: 100, near2: 50, near3: 25, huntNear: 50, huntNearCd: 3, trapRadius: 15, teamVision: true, runnerDelay: 0, hunterDelay: 0, freezeRadius: 40, pickupRadius: 35, dropDespawn: 5, startHunters: 1, area: null,
  puRunnerStart: 1, puHunterStart: 2, drops: 3, dropRespawn: 2, pu: null,
};
export const VERSION = 'v9';
const DEFAULT_CENTER = { lat: 32.7135, lng: 35.1260 };
const COLORS = ['#f97316', '#a855f7', '#22c55e', '#eab308', '#ec4899', '#14b8a6', '#f43f5e', '#84cc16', '#06b6d4', '#e879f9'];
const FRESH_MS = 120000;

const $ = (s) => document.querySelector(s);
const show = (el, on = true) => (typeof el === 'string' ? $(el) : el).classList.toggle('hidden', !on);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rand = (a, b) => a + Math.random() * (b - a);
const toRad = (x) => (x * Math.PI) / 180;
function dist(a, b) {
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(s));
}
function offsetM(p, dx, dy) {
  return { lat: p.lat + dy / 111320, lng: p.lng + dx / (111320 * Math.cos(toRad(p.lat))) };
}
function randInDisk(p, r) {
  const a = Math.random() * 2 * Math.PI, d = r * Math.sqrt(Math.random());
  return offsetM(p, d * Math.cos(a), d * Math.sin(a));
}
function fmt(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}
const circleRadius = (s, i) => Math.max(s.circleMin, Math.round(s.circleStart * Math.pow(1 - s.shrink / 100, i - 1)));
const genCode = () => Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
const genId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function toast(text, ms = 3500) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = text;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), ms);
}
function buzz(p) { try { navigator.vibrate && navigator.vibrate(p); } catch {} }
// System notification (works while the app is open, including when the screen is dimmed or you're in another app briefly)
async function notify(title, body = '', tag = 'mh') {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const opts = { body, tag, renotify: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', vibrate: [200, 100, 200] };
    const reg = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
    if (reg) await reg.showNotification(title, opts); else new Notification(title, opts);
  } catch (e) { console.warn('notify', e); }
}
function askNotify() {
  try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().then(() => S.game && renderLobby(S.game)); } catch {}
}
let actx = null;
document.addEventListener('pointerdown', () => {
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch {}
});
function beep(freq = 880, times = 1) {
  if (!actx) return;
  for (let i = 0; i < times; i++) {
    const o = actx.createOscillator(), g = actx.createGain(), t0 = actx.currentTime + i * 0.22;
    o.frequency.value = freq; o.connect(g); g.connect(actx.destination);
    g.gain.setValueAtTime(0.25, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
    o.start(t0); o.stop(t0 + 0.2);
  }
}

// ---------- app state ----------
const S = {
  db: null, store: localStorage, me: null, code: null, game: null, unsub: null, unsubConn: null,
  pos: null, fakeGps: false, lastWrite: { t: 0, lat: 0, lng: 0 },
  map: null, dyn: null, fitKey: null, screen: 'home',
  seenEvents: new Set(), lastPingSeen: 0, round: 0, warnedPing: -1, lastNearBuzz: 0, lastTier: 0, oobBuzz: 0, sosArmed: 0, safetySeen: 0, huntNearAt: 0, trackedSeen: 0, seenTraps: new Set(), trapTried: new Set(), triedDrops: new Set(), radarUntil: 0, trackUntil: 0, trackPid: null, pickTracker: null, freezeT: 0, freezeAnchor: null, freezeBusted: false, locHist: {}, nearMark: {}, dist: 0, distTotal: 0, distAnchor: null, distDirty: false,
  endDismissed: -1, tagArmed: 0, busy: false, wakeLock: null, geoWatch: null,
};
const G = () => S.game;
const isHost = () => G() && G().host === S.me;
const myPlayer = () => G()?.players?.[S.me];
const myRole = () => myPlayer()?.role;
const path = (p = '') => `games/${S.code}${p ? '/' + p : ''}`;

// ---------- boot ----------
async function boot() {
  S.db = await initDb();
  S.store = S.db.demo ? sessionStorage : localStorage; // demo: each tab is its own player
  S.fakeGps = S.db.demo || new URLSearchParams(location.search).has('fakegps');
  S.me = S.store.getItem('mh-id') || genId();
  S.store.setItem('mh-id', S.me);
  show('#demoNote', S.db.demo);
  document.querySelectorAll('.ver').forEach((e) => { e.textContent = 'Manhunt ' + VERSION + (S.db.demo ? ' · demo' : ''); });
  if (S.db.demo) window.__mh = S; // debugging hook in demo mode only
  $('#nameIn').value = localStorage.getItem('mh-name') || '';
  const qp = new URLSearchParams(location.search).get('g');
  if (qp) $('#codeIn').value = qp.toUpperCase();
  bindUi();
  startGeo();
  if (!(typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function')) startCompass();
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

  const saved = S.store.getItem('mh-code');
  if (saved) {
    const g = await S.db.get(`games/${saved}`);
    if (g && g.players && g.players[S.me]) return enterGame(saved);
    S.store.removeItem('mh-code');
  }
  setScreen('home');
}

function setScreen(name) {
  S.screen = name;
  for (const s of ['home', 'lobby', 'game']) show('#' + s, s === name);
  if (name === 'lobby') placeMap('lobbyMapSlot');
  if (name === 'game') placeMap('gameMapSlot');
}

// ---------- geolocation ----------
function startGeo() {
  if (S.fakeGps) {
    S.pos = { ...offsetM(DEFAULT_CENTER, rand(-300, 300), rand(-300, 300)), acc: 5 };
    return;
  }
  if (!navigator.geolocation) { toast('This device has no GPS access'); return; }
  S.geoWatch = navigator.geolocation.watchPosition(
    (p) => {
      S.pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
      // no compass? use the direction you're walking in
      if (Date.now() - lastCompassAt > 3000 && p.coords.heading != null && !isNaN(p.coords.heading) && (p.coords.speed || 0) > 0.8) S.heading = p.coords.heading;
      updateHeading();
    },
    (e) => toast(e.code === 1 ? 'Location blocked: allow location access for this site' : 'Waiting for GPS…'),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
  );
}
function trackDistance(g) {
  if (!S.pos || g.state?.phase !== 'playing' || !['runner', 'hunter'].includes(myRole())) { S.distAnchor = null; return; }
  if ((S.pos.acc || 0) > 50) return; // too fuzzy to count
  if (!S.distAnchor) { S.distAnchor = { ...S.pos }; return; }
  const d = dist(S.distAnchor, S.pos);
  if (d >= Math.max(12, (S.pos.acc || 0) * 0.8) && d < 500) { // ignore GPS wobble and teleports
    S.dist += d; S.distTotal += d; S.distDirty = true; S.distAnchor = { ...S.pos };
  } else if (d >= 500) S.distAnchor = { ...S.pos };
}
const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m || 0) + ' m');
function publishLoc(now) {
  if (!S.pos || !S.code || !G()) return;
  const playing = G().state?.phase === 'playing';
  if (S.distDirty && now - (S.distWriteAt || 0) > 5000) {
    S.distDirty = false; S.distWriteAt = now;
    S.db.update(path(`players/${S.me}`), { dist: Math.round(S.dist), distTotal: Math.round(S.distTotal) });
  }
  const since = now - S.lastWrite.t;
  const moved = dist(S.pos, S.lastWrite);
  if (since > (playing ? 5000 : 15000) || (moved > 10 && since > 1500)) {
    S.lastWrite = { t: now, lat: S.pos.lat, lng: S.pos.lng };
    S.db.set(path('locs/' + S.me), { lat: S.pos.lat, lng: S.pos.lng, acc: Math.round(S.pos.acc || 0), t: now });
  }
}
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && S.code && document.visibilityState === 'visible') {
      S.wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {}
}

// ---------- compass: which way you're facing ----------
let lastCompassAt = 0, headRaf = 0;
function onOrientation(e) {
  let h = null;
  if (e.webkitCompassHeading != null) h = e.webkitCompassHeading;           // iPhone
  else if (e.absolute && e.alpha != null) h = 360 - e.alpha;                // Android
  if (h == null || isNaN(h)) return;
  const so = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  S.heading = (h + so + 360) % 360; lastCompassAt = Date.now();
  if (!headRaf) headRaf = requestAnimationFrame(() => { headRaf = 0; updateHeading(); });
}
let compassOn = false;
function startCompass() {
  if (compassOn) return; compassOn = true;
  if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', onOrientation);
  else window.addEventListener('deviceorientation', onOrientation);
}
function askCompass() {
  // iPhone needs permission from a tap; Android just works
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    DeviceOrientationEvent.requestPermission().then((r) => { if (r === 'granted') startCompass(); }).catch(() => {});
  } else startCompass();
}
function updateHeading() {
  if (!S.map) return;
  if (!S.headMarker) {
    S.map.createPane('heading').style.zIndex = 390; // just under the player dots
    S.headMarker = L.marker([0, 0], { pane: 'heading', interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'head-wrap', iconSize: [120, 120], html:
        '<svg class="head-cone" viewBox="0 0 120 120" width="120" height="120"><defs><radialGradient id="hg" cx="60" cy="60" r="60" gradientUnits="userSpaceOnUse">' +
        '<stop offset="0" stop-color="#3b82f6" stop-opacity=".7"/><stop offset="1" stop-color="#3b82f6" stop-opacity="0"/></radialGradient></defs>' +
        '<path d="M60 60 L33 6 A60 60 0 0 1 87 6 Z" fill="url(#hg)"/></svg>' }) });
  }
  const on = S.pos && S.heading != null && S.screen !== 'home';
  if (!on) { if (S.map.hasLayer(S.headMarker)) S.headMarker.remove(); return; }
  S.headMarker.setLatLng([S.pos.lat, S.pos.lng]);
  if (!S.map.hasLayer(S.headMarker)) S.headMarker.addTo(S.map);
  const svg = S.headMarker.getElement()?.querySelector('.head-cone');
  // turn the short way round (359° → 1° is +2°, not -358°)
  S.headRot = S.headRot == null ? S.heading : S.headRot + ((((S.heading - S.headRot) % 360) + 540) % 360 - 180);
  if (svg) svg.style.transform = `rotate(${S.headRot}deg)`;
}

// ---------- create / join / leave ----------
function readName() {
  const n = $('#nameIn').value.trim();
  if (!n) { $('#homeErr').textContent = 'Enter your name first'; return null; }
  localStorage.setItem('mh-name', n);
  return n;
}
async function createGame() {
  const name = readName(); if (!name || S.busy) return;
  S.busy = true;
  try {
    let code = genCode();
    while (await S.db.get(`games/${code}`)) code = genCode();
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('mh-settings')) || {}; } catch {}
    let area = saved.area || null;
    // reuse the last play area unless you're somewhere else now
    if (S.pos && (!area || dist(S.pos, area) > Math.max(3000, area.r * 2))) area = { lat: S.pos.lat, lng: S.pos.lng, r: area?.r || 800 };
    await S.db.set(`games/${code}`, {
      createdAt: S.db.now(), host: S.me,
      settings: { ...DEFAULTS, ...saved, area },
      state: { phase: 'lobby', round: 0, runnerTeam: 'A' },
      players: { [S.me]: { name, team: 'A', joinedAt: S.db.now(), online: true } },
    });
    await enterGame(code);
  } catch (e) { $('#homeErr').textContent = 'Could not create game: ' + e.message; }
  S.busy = false;
}
async function joinGame() {
  const name = readName(); if (!name || S.busy) return;
  const code = $('#codeIn').value.trim().toUpperCase();
  if (code.length !== 4) { $('#homeErr').textContent = 'Enter the 4-letter code'; return; }
  S.busy = true;
  try {
    const g = await S.db.get(`games/${code}`);
    if (!g) { $('#homeErr').textContent = 'No game with that code'; S.busy = false; return; }
    const players = g.players || {};
    if (players[S.me]) {
      await S.db.update(`games/${code}/players/${S.me}`, { name, online: true });
    } else {
      const counts = { A: 0, B: 0 };
      Object.values(players).forEach((p) => { counts[p.team === 'B' ? 'B' : 'A']++; });
      const p = { name, team: counts.A <= counts.B ? 'A' : 'B', joinedAt: S.db.now(), online: true };
      if (g.state?.phase !== 'lobby') {
        // late joiner becomes a hunter
        p.role = 'hunter';
        if (g.settings?.mode === 'classic') p.team = g.state.runnerTeam === 'A' ? 'B' : 'A';
      }
      await S.db.set(`games/${code}/players/${S.me}`, p);
      await S.db.push(`games/${code}/events`, { t: S.db.now(), text: `${name} joined` });
    }
    await enterGame(code);
  } catch (e) { $('#homeErr').textContent = 'Could not join: ' + e.message; }
  S.busy = false;
}
async function enterGame(code) {
  S.code = code;
  S.store.setItem('mh-code', code);
  S.seenEvents = new Set(Object.keys((await S.db.get(path('events'))) || {}));
  S.lastPingSeen = ((await S.db.get(path('ping'))) || {}).i || 0;
  S.unsub && S.unsub();
  S.unsub = S.db.listen(path(), onGame);
  S.unsubConn && S.unsubConn();
  S.unsubConn = S.db.onConnected((ok) => {
    if (!ok || !S.code) return;
    S.db.onDisconnectSet(path(`players/${S.me}/online`), false);
    S.db.set(path(`players/${S.me}/online`), true);
  });
  S.lastWrite.t = 0;
  const mine = (await S.db.get(path(`players/${S.me}`))) || {};
  S.dist = mine.dist || 0; S.distTotal = mine.distTotal || 0; S.distAnchor = null;
  keepAwake();
  history.replaceState(null, '', location.pathname + (S.db.demo ? '?demo' : '') );
}
async function leaveGame() {
  if (!S.code) return;
  const g = G();
  if (g && g.state?.phase === 'lobby') {
    await S.db.update(path(), { [`players/${S.me}`]: null, [`locs/${S.me}`]: null });
  } else {
    await S.db.set(path(`players/${S.me}/online`), false);
  }
  S.unsub && S.unsub(); S.unsub = null;
  S.unsubConn && S.unsubConn(); S.unsubConn = null;
  S.store.removeItem('mh-code');
  S.code = null; S.game = null; S.fitKey = null;
  try { S.wakeLock && S.wakeLock.release(); } catch {}
  setScreen('home');
}

// ---------- game updates ----------
function onGame(g) {
  if (!S.code) return;
  if (!g || !g.players || !g.players[S.me]) {
    S.game = null;
    S.unsub && S.unsub(); S.unsub = null;
    S.store.removeItem('mh-code'); S.code = null;
    toast(g ? 'You were removed from the game' : 'Game closed');
    setScreen('home');
    return;
  }
  const prev = S.game;
  S.game = g;
  g.settings = { ...DEFAULTS, ...(g.settings || {}) };
  if (g.host === S.me) { try { localStorage.setItem('mh-settings', JSON.stringify(g.settings)); } catch {} }
  // location history, for showing teammates with a delay
  const tnow = S.db.now();
  for (const [id, l] of Object.entries(g.locs || {})) {
    const h = S.locHist[id] || (S.locHist[id] = []);
    if (!h.length || h[h.length - 1].t !== l.t) h.push({ lat: l.lat, lng: l.lng, t: l.t });
    while (h.length > 2 && h[0].t < tnow - 11 * 60000) h.shift();
  }
  const st = g.state || {};

  if (st.round !== S.round) {
    S.round = st.round; S.lastPingSeen = 0; S.warnedPing = -1; S.fitKey = null;
    if (prev) { S.dist = 0; S.distAnchor = null; }
    S.triedDrops = new Set(); S.trapTried = new Set(); S.huntNearAt = 0; S.radarUntil = 0; S.trackUntil = 0; S.freezeT = 0; S.pickTracker = null;
  }

  // events → toasts
  for (const [k, ev] of Object.entries(g.events || {})) {
    if (!S.seenEvents.has(k)) { S.seenEvents.add(k); if (!ev.silent) toast(ev.text); }
  }
  // role change (e.g. infected)
  const role = myRole();
  if (prev && prev.players?.[S.me]?.role === 'runner' && role === 'hunter' && st.phase === 'playing') {
    buzz([300, 100, 300]); toast("You're a hunter now. Go get them!", 5000); notify('🧟 You were infected!', "You're a hunter now. Go get them!", 'role');
  }
  // new ping
  if (g.ping && g.ping.i > S.lastPingSeen && st.phase === 'playing') {
    S.lastPingSeen = g.ping.i;
    if (role === 'runner') { toast('📡 Hunters just got a ping on your area'); buzz(200); }
    else { toast(`📡 Ping #${g.ping.i}! Runner areas updated`); buzz([200, 100, 200]); beep(880, 2); notify(`📡 Ping #${g.ping.i}`, 'Runner areas updated on the map', 'ping'); }
  }

  for (const [id, t] of Object.entries(g.traps || {})) {
    if (!t.trig || S.seenTraps.has(id)) continue;
    S.seenTraps.add(id);
    if (!prev || st.phase !== 'playing') continue; // don't replay old traps when (re)joining
    if (t.by === S.me) {
      buzz([200, 80, 200, 80, 600]); beep(1100, 3);
      toast(`🪤 ${t.trig.name} walked into your trap!`, 6000);
      notify('🪤 Trap triggered!', `${t.trig.name} walked into your trap`, 'trap');
    } else if (role === 'hunter') toast(`🪤 ${t.trig.name} walked into ${t.byName}'s trap!`, 5000);
  }
  if (st.endReason === 'safety' && st.safety && st.safety.t !== S.safetySeen) {
    S.safetySeen = st.safety.t; S.endDismissed = -1;
    if (st.safety.pid !== S.me) { buzz([800, 200, 800, 200, 800]); beep(1000, 5); notify(`🆘 ${st.safety.name} pressed SOS`, 'The game is stopped. Open the app to see where they are.', 'sos'); }
  }
  if (st.phase === 'lobby') { setScreen('lobby'); renderLobby(g); }
  else { setScreen('game'); renderGame(g); }
}

// ---------- lobby ----------
let settingsBuiltFor = null;
function renderLobby(g) {
  const s = g.settings, host = isHost();
  $('#lobbyCode').textContent = S.code;
  const ids = Object.keys(g.players).sort((a, b) => (g.players[a].joinedAt || 0) - (g.players[b].joinedAt || 0));
  $('#playersTitle').textContent = `Players (${ids.length})`;
  if (s.mode === 'classic') {
    $('#playersHint').textContent = `Team ${g.state.runnerTeam || 'A'} runs first, then teams swap.` + (host ? ' Tap a player to switch their team.' : '');
  } else {
    const n = ids.filter((id) => g.players[id].startHunter).length;
    $('#playersHint').textContent = (n ? `${n} chosen to start as hunter.` : `${s.startHunters} random player(s) start as hunter.`) + (host ? ' Tap players to choose starting hunters.' : '');
  }
  $('#playerList').innerHTML = '<div class="plist">' + ids.map((id) => {
    const p = g.players[id];
    const chip = s.mode === 'classic'
      ? `<span class="chip ${p.team === 'B' ? 'B' : 'A'}">Team ${p.team === 'B' ? 'B' : 'A'}</span>`
      : (p.startHunter ? '<span class="chip hunter">Starts hunter</span>' : '<span class="chip runner">Runner</span>');
    const tags = [id === g.host ? 'host' : '', id === S.me ? 'you' : ''].filter(Boolean).join(', ');
    return `<div class="prow ${host ? 'tap' : ''}" data-pid="${id}"><span class="dot ${p.online === false ? 'off' : ''}"></span>
      <span class="nm">${esc(p.name)}${tags ? ` <span class="muted small">(${tags})</span>` : ''}</span>${chip}</div>`;
  }).join('') + '</div>';
  show('#hostTeamBtns', host);
  $('#shuffleBtn').textContent = s.mode === 'classic' ? 'Shuffle teams' : 'Clear picks';

  // area
  show('#areaCtl', host);
  $('#areaHint').textContent = s.area
    ? (host ? 'Tap the map to move the center. Leaving the area shows your exact spot to hunters.' : 'Leaving this circle shows your exact spot to hunters.')
    : (host ? 'Tap the map to set the center of the play area.' : 'The host is choosing the play area.');
  if (s.area) { $('#areaR').value = s.area.r; $('#areaRVal').textContent = s.area.r + ' m'; }

  // settings
  const key = host ? 'host' : 'guest';
  if (settingsBuiltFor !== key + s.mode) { buildSettings(host, s); settingsBuiltFor = key + s.mode; }
  if (host) fillSettings(s); else $('#settings').innerHTML = settingsSummary(s);

  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  show('#notifyCard', perm !== 'granted');
  $('#notifyText').textContent = perm === 'denied'
    ? 'Notifications are blocked. Turn them on for this site in your phone settings to get game alerts.'
    : perm === 'unsupported'
      ? "This browser can't show notifications. On iPhone, add the app to your home screen first."
      : 'Get alerts for pings, nearby players and traps.';
  show('#notifyBtn', perm === 'default');
  show('#startBtn', host);
  show('#waitHost', !host);
  drawMap(g, S.db.now());
}

const FIELDS = [
  ['duration', 'Round length (min)', 0, 240, '0 = no time limit'],
  ['headStart', 'Head start (min)', 0, 60],
  ['pingMin', 'Ping every… from (min)', 0.5, 60],
  ['pingMax', '…to (min)', 0.5, 60, 'Each ping comes at a random time in this range'],
  ['circleStart', 'First circle radius (m)', 30, 5000],
  ['shrink', 'Circle shrinks each ping (%)', 0, 90],
  ['circleMin', 'Smallest circle (m)', 10, 3000],
  ['warnSec', 'Warn runners before ping (s)', 0, 300],
  ['near1', 'Hunter alert ♥ (m)', 0, 2000, 'Runners see hearts as a hunter gets closer'],
  ['near2', 'Hunter alert ♥♥ (m)', 0, 2000],
  ['near3', 'Hunter alert ♥♥♥ + vibrate (m)', 0, 2000],
  ['huntNear', 'Tell hunters a runner is within (m)', 0, 2000, '0 = off'],
  ['huntNearCd', '…at most once every (min)', 0, 60],
  ['trapRadius', 'Trap trigger radius (m)', 5, 100],
  ['freezeRadius', 'Freeze: how far runners may drift (m)', 10, 200, 'Phone GPS wobbles 10–20 m even when standing still'],
  ['runnerDelay', 'Runners see teammates with delay (s)', 0, 600, '0 = live. Only applies when teammates can see each other'],
  ['hunterDelay', 'Hunters see teammates with delay (s)', 0, 600],
  ['startHunters', 'Starting hunters', 1, 50, 'Used when you don\'t pick them yourself', 'infection'],
  ['puHunterStart', 'Hunter starting power-ups', 0, 5],
  ['puRunnerStart', 'Runner starting power-ups', 0, 5],
  ['drops', 'Power-up drops on the map', 0, 10],
  ['pickupRadius', 'Pickup radius (m)', 5, 200, 'Walk this close to a ⚡ drop to grab a random power-up'],
  ['dropRespawn', 'New drop every (min)', 0.5, 30],
  ['dropDespawn', 'Drops vanish if nobody comes near for (min)', 0, 60, '"Near" = within 150 m. 0 = drops never vanish'],
];
function buildSettings(host, s) {
  if (!host) return;
  $('#settings').innerHTML = `
    <div class="seg" id="modeSeg">
      <button data-mode="classic">Classic</button><button data-mode="infection">Infection</button>
    </div>
    <p class="muted small" id="modeDesc"></p>
    <div class="sgrid">${FIELDS.filter((f) => !f[5] || f[5] === s.mode).map((f) => `
      <label for="s_${f[0]}">${f[1]}</label><input id="s_${f[0]}" data-k="${f[0]}" type="number" inputmode="decimal" min="${f[2]}" max="${f[3]}" step="any">
      ${f[4] ? `<div class="hint">${f[4]}</div>` : ''}`).join('')}
    </div>
    <label class="tog"><input type="checkbox" id="s_teamVision"> Teammates see each other's exact location</label>
    <h4 class="sub">Power-ups in play</h4>
    <div class="puchips">${Object.entries(PU).map(([k, d]) => `<button class="puchip ${d.side}" data-pu="${k}" title="${esc(d.desc)}">${d.icon} ${d.name}</button>`).join('')}</div>
    <p class="muted small">Tap to switch on or off. Green = runner, red = hunter.</p>`;
  $('#settings').querySelector('.puchips').onclick = (e) => {
    const b = e.target.closest('[data-pu]'); if (!b) return;
    S.db.set(path('settings/pu/' + b.dataset.pu), !puOn(G().settings, b.dataset.pu));
  };
  $('#s_teamVision').onchange = (e) => S.db.set(path('settings/teamVision'), e.target.checked);
  $('#modeSeg').onclick = (e) => {
    const m = e.target.dataset.mode;
    if (m) S.db.set(path('settings/mode'), m);
  };
  $('#settings').querySelectorAll('input[data-k]').forEach((inp) => {
    inp.onchange = () => {
      const f = FIELDS.find((x) => x[0] === inp.dataset.k);
      let v = parseFloat(inp.value);
      if (isNaN(v)) v = DEFAULTS[f[0]];
      v = Math.min(f[3], Math.max(f[2], v));
      const upd = { [f[0]]: v };
      const cur = G().settings;
      if (f[0] === 'pingMin' && v > cur.pingMax) upd.pingMax = v;
      if (f[0] === 'pingMax' && v < cur.pingMin) upd.pingMin = v;
      if (f[0] === 'near1') { if (cur.near2 > v) upd.near2 = v; if (cur.near3 > v) upd.near3 = Math.min(cur.near3, v); }
      if (f[0] === 'near2') { if (cur.near1 < v) upd.near1 = v; if (cur.near3 > v) upd.near3 = v; }
      if (f[0] === 'near3') { if (cur.near2 < v) upd.near2 = v; if (cur.near1 < v) upd.near1 = v; }
      S.db.update(path('settings'), upd);
    };
  });
}
function fillSettings(s) {
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === s.mode));
  $('#modeDesc').textContent = s.mode === 'classic'
    ? 'Two teams. One runs, one hunts. Tagged runners are out. Then the teams swap.'
    : 'A few hunters start. Every tagged runner becomes a hunter. The game ends when no one is left.';
  $('#s_teamVision').checked = !!s.teamVision;
  document.querySelectorAll('.puchip').forEach((b) => b.classList.toggle('off', !puOn(s, b.dataset.pu)));
  document.querySelectorAll('#settings input[data-k]').forEach((inp) => {
    if (document.activeElement !== inp) inp.value = s[inp.dataset.k];
  });
}
function settingsSummary(s) {
  const li = [
    s.mode === 'classic' ? '<b>Classic</b>: teams take turns running and hunting' : '<b>Infection</b>: tagged runners become hunters',
    s.duration ? `Round length: ${s.duration} min` : 'No time limit',
    `Head start: ${s.headStart} min`,
    `Pings every ${s.pingMin}–${s.pingMax} min (random)`,
    `Circle: ${s.circleStart} m, shrinking ${s.shrink}% per ping, down to ${s.circleMin} m`,
    `Runners get a ${s.warnSec}s ping warning`,
    `Hunter alerts: ♥ ${s.near1} m · ♥♥ ${s.near2} m · ♥♥♥ + vibrate ${s.near3} m`,
    s.huntNear > 0 ? `Hunters are told when a runner is within ${s.huntNear} m (at most every ${s.huntNearCd} min)` : 'Hunters get no proximity alerts',
    s.teamVision ? `Teammates see each other${s.runnerDelay || s.hunterDelay ? ` (delay: runners ${s.runnerDelay}s, hunters ${s.hunterDelay}s)` : ' live'}` : 'Teammates can\'t see each other',
    `Freeze: runners may drift ${s.freezeRadius} m · pickup radius ${s.pickupRadius} m` + (s.dropDespawn ? ` · unvisited drops vanish after ${s.dropDespawn} min` : ''),
    `Power-ups: hunters start with ${s.puHunterStart}, runners with ${s.puRunnerStart}; ${s.drops} drops on the map`,
    'In play: ' + Object.keys(PU).filter((k) => puOn(s, k)).map((k) => PU[k].icon + ' ' + PU[k].name).join(', '),
  ];
  return `<ul class="summary">${li.map((x) => `<li>${x}</li>`).join('')}</ul>`;
}
async function onPlayerTap(pid) {
  const g = G(); if (!isHost() || !g || g.state.phase !== 'lobby') return;
  const p = g.players[pid]; if (!p) return;
  if (g.settings.mode === 'classic') S.db.set(path(`players/${pid}/team`), p.team === 'B' ? 'A' : 'B');
  else S.db.set(path(`players/${pid}/startHunter`), p.startHunter ? null : true);
}
async function shuffle() {
  const g = G(); if (!isHost()) return;
  const ids = Object.keys(g.players).sort(() => Math.random() - 0.5);
  const upd = {};
  if (g.settings.mode === 'classic') ids.forEach((id, i) => { upd[`players/${id}/team`] = i % 2 ? 'B' : 'A'; });
  else ids.forEach((id) => { upd[`players/${id}/startHunter`] = null; });
  S.db.update(path(), upd);
}

// ---------- start / end ----------
async function startGame(nextRound = false) {
  const g = G(); if (!isHost() || !g) return;
  const s = g.settings, now = S.db.now();
  if (!s.area) { toast('Set the play area first: tap the map'); return; }
  const ids = Object.keys(g.players);
  let runnerTeam = g.state.runnerTeam || 'A';
  if (nextRound && s.mode === 'classic') runnerTeam = runnerTeam === 'A' ? 'B' : 'A';
  const roles = {};
  if (s.mode === 'classic') {
    ids.forEach((id) => { roles[id] = (g.players[id].team === 'B' ? 'B' : 'A') === runnerTeam ? 'runner' : 'hunter'; });
  } else {
    let hunters = ids.filter((id) => g.players[id].startHunter);
    if (!hunters.length) hunters = [...ids].sort(() => Math.random() - 0.5).slice(0, Math.min(s.startHunters, ids.length - 1));
    ids.forEach((id) => { roles[id] = hunters.includes(id) ? 'hunter' : 'runner'; });
  }
  const nR = Object.values(roles).filter((r) => r === 'runner').length;
  if (!nR || nR === ids.length) {
    toast(ids.length < 2 ? 'You need at least 2 players' : 'Both sides need at least one player');
    return;
  }
  const hsEnd = now + s.headStart * 60000;
  const round = (g.state.round || 0) + 1;
  const upd = {
    state: {
      phase: 'playing', round, runnerTeam, startedAt: now, headStartEnds: hsEnd,
      endsAt: s.duration > 0 ? hsEnd + s.duration * 60000 : 0,
      nextPingAt: hsEnd + rand(s.pingMin, s.pingMax) * 60000, pingIndex: 0, safety: null,
      dropSeq: s.drops, nextDropAt: hsEnd + s.dropRespawn * 60000,
    },
    ping: null, events: null, drops: null, traps: null,
  };
  ids.forEach((id) => {
    upd[`players/${id}/role`] = roles[id]; upd[`players/${id}/caughtAt`] = null;
    upd[`players/${id}/fx`] = null; upd[`players/${id}/inv`] = startingInv(s, roles[id]); upd[`players/${id}/dist`] = 0;
  });
  if (s.area && s.drops > 0) {
    upd.drops = {};
    for (let i = 1; i <= s.drops; i++) { const p = randInDisk(s.area, s.area.r * 0.95); upd.drops[`d${i}`] = { lat: p.lat, lng: p.lng, t: now }; }
  }
  try { await S.db.update(path(), upd); }
  catch (e) { toast('Could not start: ' + e.message, 8000); console.error(e); return; }
  const label = s.mode === 'classic' ? `Round ${round}: Team ${runnerTeam} runs!` : `Infection round ${round} started!`;
  S.db.push(path('events'), { t: now, text: label });
}
async function endGame(reason) {
  const g = G(); if (!g) return;
  const now = S.db.now();
  const survivors = Object.values(g.players).filter((p) => p.role === 'runner').map((p) => p.name);
  await S.db.transaction(path('state'), (cur) => {
    if (!cur) return cur;
    if (cur.phase !== 'playing') return;
    return { ...cur, phase: 'ended', endReason: reason, endedAt: now, survivors };
  });
}
async function markCaught(pid) {
  const g = G(); if (!g || g.state.phase !== 'playing') return;
  const p = g.players[pid]; if (!p || p.role !== 'runner') return;
  const inf = g.settings.mode === 'infection';
  const now = S.db.now();
  await S.db.update(path(`players/${pid}`), { role: inf ? 'hunter' : 'caught', caughtAt: now, fx: null,
    inv: inf ? startingInv(g.settings, 'hunter') : null });
  S.db.push(path('events'), { t: now, text: inf ? `🧟 ${p.name} was infected!` : `🎯 ${p.name} was caught!` });
}

async function safetyStop() {
  const g = G(); if (!g) return;
  const me = myPlayer(), now = S.db.now();
  const safety = { pid: S.me, name: me?.name || '?', t: now, ...(S.pos ? { lat: S.pos.lat, lng: S.pos.lng } : {}) };
  S.lastWrite.t = 0; publishLoc(now);
  await S.db.update(path('state'), { phase: 'ended', endReason: 'safety', endedAt: now, safety,
    survivors: Object.values(g.players).filter((p) => p.role === 'runner').map((p) => p.name) });
  S.db.push(path('events'), { t: now, text: `🆘 ${safety.name} pressed SOS`, silent: true });
}

// ---------- the 1-second loop ----------
let pingBusy = false, endBusy = false, dropBusy = false, pickBusy = false;
async function tick() {
  const g = G(); if (!g) return;
  const now = S.db.now();
  trackDistance(g);
  publishLoc(now);
  const st = g.state || {}, s = g.settings;
  if (st.phase === 'playing') {
    // pings: any client may claim, the transaction makes sure only one does
    if (now >= st.nextPingAt && !pingBusy) {
      pingBusy = true;
      try {
        const before = st.pingIndex || 0;
        const res = await S.db.transaction(path('state'), (cur) => {
          if (!cur) return cur;
          if (cur.phase !== 'playing' || cur.nextPingAt > now || (cur.pingIndex || 0) !== before) return;
          const ss = G().settings;
          return { ...cur, pingIndex: before + 1, nextPingAt: now + rand(ss.pingMin, ss.pingMax) * 60000,
            lastPingBy: S.me, sharpUsed: !!cur.sharpNext, sharpNext: null };
        });
        if (res.committed && res.value && res.value.lastPingBy === S.me && res.value.pingIndex === before + 1) {
          const { ping, clear } = buildPing(G(), before + 1, now, res.value.sharpUsed);
          await S.db.update(path(), { ping, ...clear });
        }
      } catch (e) { console.warn('ping', e); }
      pingBusy = false;
    }
    // power-up drops: keep the map stocked, at most one new drop per respawn period
    const active = Object.values(g.drops || {}).filter((d) => d.lat != null && !d.takenBy).length;
    if (s.drops > 0 && s.area && active < s.drops && now >= (st.nextDropAt || 0) && !dropBusy) {
      dropBusy = true;
      try {
        const seq = st.dropSeq || 0;
        const res = await S.db.transaction(path('state'), (cur) => {
          if (!cur) return cur;
          if (cur.phase !== 'playing' || (cur.nextDropAt || 0) > now || (cur.dropSeq || 0) !== seq) return;
          return { ...cur, dropSeq: seq + 1, nextDropAt: now + G().settings.dropRespawn * 60000, dropBy: S.me };
        });
        if (res.committed && res.value?.dropBy === S.me && res.value.dropSeq === seq + 1) {
          const p = randInDisk(s.area, s.area.r * 0.95);
          await S.db.set(path(`drops/d${seq + 1}`), { lat: p.lat, lng: p.lng, t: now });
        }
      } catch (e) { console.warn('drop', e); }
      dropBusy = false;
    }
    // mark drops as visited, and remove drops nobody has come near for a while
    for (const [id, d] of Object.entries(g.drops || {})) {
      if (d.lat == null || d.takenBy) continue;
      if (S.pos && ['runner', 'hunter'].includes(myRole()) && dist(S.pos, d) <= 150 && now - (S.nearMark[id] || 0) > 30000) {
        S.nearMark[id] = now; S.db.set(path(`drops/${id}/near`), now);
      }
      if (s.dropDespawn > 0 && now - Math.max(d.t || 0, d.near || 0) > s.dropDespawn * 60000 && !S.nearMark['gone' + id]) {
        S.nearMark['gone' + id] = now;
        S.db.transaction(path(`drops/${id}`), (cur) => {
          if (!cur) return cur;
          if (cur.takenBy || now - Math.max(cur.t || 0, cur.near || 0) <= s.dropDespawn * 60000) return;
          return null;
        }).catch(() => {});
      }
    }
    // pick up drops you're standing on
    const role = myRole();
    if (S.pos && (role === 'runner' || role === 'hunter') && !pickBusy && !(role === 'hunter' && now < st.headStartEnds)) {
      const hit = Object.entries(g.drops || {}).find(([id, d]) => d.lat != null && !d.takenBy && !S.triedDrops.has(id) && dist(S.pos, d) <= s.pickupRadius);
      if (hit) {
        pickBusy = true; S.triedDrops.add(hit[0]);
        try {
          const res = await S.db.transaction(path(`drops/${hit[0]}/takenBy`), (cur) => (cur ? undefined : S.me));
          if (res.committed && res.value === S.me) {
            const type = randomPu(s, role);
            if (type) {
              await S.db.push(path(`players/${S.me}/inv`), type);
              toast(`⚡ Picked up ${PU[type].icon} ${PU[type].name}!`); buzz([100, 60, 100]); beep(1200, 1);
            }
          }
        } catch (e) { console.warn('pickup', e); }
        pickBusy = false;
      }
    }
    // runners walking into traps
    if (S.pos && role === 'runner') {
      for (const [id, t] of Object.entries(g.traps || {})) {
        if (t.trig || t.lat == null || S.trapTried.has(id) || dist(S.pos, t) > s.trapRadius) continue;
        S.trapTried.add(id);
        const name = myPlayer().name;
        S.db.transaction(path(`traps/${id}/trig`), (cur) => (cur ? undefined : { pid: S.me, name, t: now })).then((res) => {
          if (res.committed && res.value?.pid === S.me) {
            buzz([600, 150, 600]); toast('🪤 You walked into a trap! The hunter knows where you are.', 5000);
            notify('🪤 You walked into a trap!', 'The hunter who set it knows where you are. Move!', 'trap');
          }
        }).catch(() => {});
      }
    }
    // end conditions
    const runners = Object.values(g.players).filter((p) => p.role === 'runner');
    const reason = !runners.length ? 'caught' : (st.endsAt && now >= st.endsAt ? 'time' : null);
    if (reason && !endBusy) { endBusy = true; try { await endGame(reason); } catch {} endBusy = false; }
  }
  if (S.screen === 'game') {
    updateHud(g, now);
    const fast = now < S.radarUntil || now < S.trackUntil || (st.freeze && now < st.freeze.until + 2000)
      || Object.values(g.players).some((p) => p.fx?.exposedUntil > now - 2000);
    if (fast || now % 5000 < 1000) drawMap(g, now);
  }
}
function buildPing(g, i, now, sharp) {
  const s = g.settings, circles = {}, clear = {};
  let r = circleRadius(s, i);
  if (sharp) r = Math.max(10, Math.round(r / 2));
  for (const [id, p] of Object.entries(g.players)) {
    if (p.role !== 'runner') continue;
    const fx = p.fx || {}, loc = g.locs?.[id];
    for (const k of ['ghostNext', 'decoyNext', 'smokeNext']) if (fx[k]) clear[`players/${id}/fx/${k}`] = null;
    if (fx.ghostNext || !loc || now - loc.t >= 3 * 60000) { circles[id] = { noSignal: true }; continue; }
    const rr = fx.smokeNext ? r * 2 : r;
    const c = fx.decoyNext && s.area ? randInDisk(s.area, s.area.r) : randInDisk(loc, rr);
    circles[id] = { lat: c.lat, lng: c.lng, r: rr };
  }
  return { ping: { i, t: now, r, sharp: !!sharp, circles }, clear };
}

// ---------- power-ups ----------
const PU = {
  ghost:   { side: 'runner', icon: '👻', name: 'Ghost', desc: 'Your next ping shows "no signal".' },
  decoy:   { side: 'runner', icon: '🎭', name: 'Decoy', desc: 'Your next ping circle lands somewhere random in the play area.' },
  smoke:   { side: 'runner', icon: '💨', name: 'Smoke', desc: 'Your next ping circle is twice as big.' },
  radar:   { side: 'runner', icon: '📡', name: 'Radar', desc: "See every hunter's exact spot for 10 seconds." },
  jammer:  { side: 'runner', icon: '📵', name: 'Jammer', desc: "For 60 s, hunters within 150 m of you can't see their teammates." },
  scan:    { side: 'hunter', icon: '🔍', name: 'Scan', desc: 'Trigger a ping right now.' },
  sharp:   { side: 'hunter', icon: '🎯', name: 'Sharp ping', desc: 'The next ping circles are half the size.' },
  tracker: { side: 'hunter', icon: '📍', name: 'Tracker', desc: "See one runner's exact spot for 10 seconds." },
  silent:  { side: 'hunter', icon: '🤫', name: 'Silent step', desc: "For 2 min you don't set off runners' hearts." },
  trap:    { side: 'hunter', icon: '🪤', name: 'Trap', desc: "Set a hidden trap where you stand. When a runner walks into it, you're notified and see where." },
  freeze:  { side: 'hunter', icon: '🧊', name: 'Freeze', desc: 'Runners must hold still for 30 s. Anyone who moves is revealed for 60 s.' },
};
const puOn = (s, type) => s.pu?.[type] !== false;
function randomPu(s, side) {
  const pool = Object.keys(PU).filter((k) => PU[k].side === side && puOn(s, k));
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
}
function startingInv(s, side) {
  const n = side === 'hunter' ? s.puHunterStart : s.puRunnerStart, inv = {};
  for (let i = 0; i < n; i++) { const t = randomPu(s, side); if (t) inv['s' + i + Math.random().toString(36).slice(2, 6)] = t; }
  return Object.keys(inv).length ? inv : null;
}
async function usePu(key, targetPid) {
  const g = G(); if (!g || g.state.phase !== 'playing') return;
  const type = myPlayer()?.inv?.[key], role = myRole(), now = S.db.now(), st = g.state;
  if (!type || !PU[type] || PU[type].side !== role) return toast("You can't use that now");
  if (role === 'hunter' && now < st.headStartEnds) return toast('Wait for the head start to finish');
  if (type === 'tracker' && !targetPid) { S.pickTracker = key; renderPuSheet(g); return; }
  if (type === 'freeze' && st.freeze && now < st.freeze.until) return toast('A freeze is already running');
  await S.db.set(path(`players/${S.me}/inv/${key}`), null);
  show('#puSheet', false);
  const me = path(`players/${S.me}/fx`);
  switch (type) {
    case 'ghost': await S.db.set(me + '/ghostNext', true); toast('👻 Your next ping will show no signal'); break;
    case 'decoy': await S.db.set(me + '/decoyNext', true); toast('🎭 Your next circle will be a decoy'); break;
    case 'smoke': await S.db.set(me + '/smokeNext', true); toast('💨 Your next circle will be twice as big'); break;
    case 'radar': S.radarUntil = now + 10000; toast('📡 Radar on for 10 s'); break;
    case 'jammer': await S.db.set(me + '/jamUntil', now + 60000); toast('📵 Jamming nearby hunters for 60 s'); break;
    case 'scan': {
      await S.db.transaction(path('state'), (cur) => {
        if (!cur) return cur;
        if (cur.phase !== 'playing') return;
        return { ...cur, nextPingAt: Math.min(cur.nextPingAt, now) };
      });
      S.db.push(path('events'), { t: now, text: `🔍 ${myPlayer().name} used Scan` });
      break;
    }
    case 'sharp': await S.db.set(path('state/sharpNext'), true); toast('🎯 The next ping will be extra sharp'); break;
    case 'tracker': {
      S.trackUntil = now + 10000; S.trackPid = targetPid; S.pickTracker = null;
      await S.db.set(path(`players/${targetPid}/fx/trackedUntil`), now + 10000);
      toast(`📍 Tracking ${g.players[targetPid]?.name} for 10 s`); show('#puSheet', false);
      break;
    }
    case 'trap': {
      if (!S.pos) { toast('No GPS position yet'); return; }
      await S.db.push(path('traps'), { lat: S.pos.lat, lng: S.pos.lng, by: S.me, byName: myPlayer().name, t: now });
      toast('🪤 Trap set here. You\'ll be notified when a runner walks into it');
      break;
    }
    case 'silent': await S.db.set(me + '/silentUntil', now + 120000); toast('🤫 Silent for 2 minutes'); break;
    case 'freeze': {
      await S.db.set(path('state/freeze'), { t: now, until: now + 30000, by: myPlayer().name });
      S.db.push(path('events'), { t: now, text: `🧊 ${myPlayer().name} called FREEZE! Runners: hold still for 30 s` });
      break;
    }
  }
  drawMap(G(), now);
}
function renderPuSheet(g) {
  const p = myPlayer(), role = myRole(), inv = Object.entries(p?.inv || {}), now = S.db.now();
  const fx = p?.fx || {};
  const active = [
    fx.ghostNext && '👻 Ghost on next ping', fx.decoyNext && '🎭 Decoy on next ping', fx.smokeNext && '💨 Smoke on next ping',
    fx.jamUntil > now && '📵 Jamming', fx.silentUntil > now && '🤫 Silent',
    role === 'hunter' && g.state.sharpNext && '🎯 Next ping is sharp',
  ].filter(Boolean);
  let html = active.length ? `<p class="muted small">Active: ${active.join(' · ')}</p>` : '';
  if (S.pickTracker) {
    const runners = Object.entries(g.players).filter(([, q]) => q.role === 'runner');
    html += '<p><b>Track which runner?</b></p><div class="col">' + runners.map(([id, q]) =>
      `<button class="btn" data-track="${id}">📍 ${esc(q.name)}</button>`).join('') +
      '<button class="btn ghost small" data-track="">Cancel</button></div>';
  } else if (!inv.length) {
    html += `<p class="muted">No power-ups. Grab ⚡ drops on the map by walking within ${g.settings.pickupRadius} m of them.</p>`;
  } else {
    html += '<div class="plist">' + inv.map(([k, t]) => {
      const d = PU[t]; if (!d) return '';
      const usable = d.side === role;
      return `<div class="prow"><span class="pu-ic">${d.icon}</span><span class="nm">${d.name}<br><span class="muted small">${d.desc}</span></span>
        <button class="btn small ${usable ? 'primary' : ''}" data-use="${k}" ${usable ? '' : 'disabled'}>Use</button></div>`;
    }).join('') + '</div>';
  }
  if ($('#puList').dataset.html !== html) { $('#puList').innerHTML = html; $('#puList').dataset.html = html; }
}

// ---------- game screen ----------
function renderGame(g) {
  const st = g.state, role = myRole(), host = isHost();
  show('#tagBtn', role === 'runner' && st.phase === 'playing');
  show('#hostGameCtl', host && st.phase === 'playing');
  renderSheet(g);
  // end overlay
  const ended = st.phase === 'ended';
  show('#endOverlay', ended && S.endDismissed !== st.round);
  if (ended) {
    const inf = g.settings.mode === 'infection';
    const surv = st.survivors || [];
    if (st.endReason === 'safety' && st.safety) {
      const sf = st.safety, live = g.locs?.[sf.pid];
      const l = live && live.t >= sf.t - 60000 ? live : sf;
      $('#endTitle').textContent = '🆘 Game stopped for safety';
      if (sf.pid === S.me) {
        $('#endSub').textContent = 'Everyone can see your location now. Stay where you are if you can.';
        $('#endExtra').innerHTML = '';
      } else {
        const dm = S.pos && l.lat != null ? ` (${Math.round(dist(S.pos, l))} m from you)` : '';
        $('#endSub').textContent = `${sf.name} pressed SOS${dm}.`;
        $('#endExtra').innerHTML = l.lat != null
          ? `<a class="btn danger" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lng}&travelmode=walking">Navigate to ${esc(sf.name)}</a>`
          : '<span class="muted">Their location is not available.</span>';
      }
    } else if (st.endReason === 'caught') {
      $('#endTitle').textContent = inf ? '🧟 No survivors!' : '🎯 Hunters win!';
      const last = Object.values(g.players).filter((p) => p.caughtAt).sort((a, b) => b.caughtAt - a.caughtAt)[0];
      $('#endSub').textContent = (inf ? 'Everyone was infected.' : 'Every runner was caught.') + (last ? ` Last one standing: ${last.name}.` : '');
    } else if (st.endReason === 'time') {
      $('#endTitle').textContent = '⏱ Time\'s up: runners win!';
      $('#endSub').textContent = `Survived: ${surv.join(', ')}`;
    } else {
      $('#endTitle').textContent = 'Round ended';
      $('#endSub').textContent = surv.length ? `Still free: ${surv.join(', ')}` : '';
    }
    if (st.endReason !== 'safety') {
      const rows = Object.entries(g.players).map(([id, p]) => [p.name, id === S.me ? S.dist : p.dist || 0, id === S.me ? S.distTotal : p.distTotal || 0])
        .sort((a, b) => b[1] - a[1]);
      $('#endExtra').innerHTML = '<div class="dist-table"><b>🏃 Distance this round</b>' + rows.map(([n, d, t]) =>
        `<div class="row"><span>${esc(n)}</span><span>${fmtDist(d)}${t > d + 50 ? ` <span class="muted small">· ${fmtDist(t)} total</span>` : ''}</span></div>`).join('') + '</div>';
    }
    show('#endHost', host); show('#endWait', !host);
    $('#nextRoundBtn').textContent = inf ? 'Play again' : `Swap teams: Team ${st.runnerTeam === 'A' ? 'B' : 'A'} runs`;
  }
  updateHud(g, S.db.now());
  drawMap(g, S.db.now());
}
function renderSheet(g) {
  const host = isHost(), playing = g.state.phase === 'playing', now = S.db.now();
  const order = { runner: 0, hunter: 1, caught: 2 };
  const ids = Object.keys(g.players).sort((a, b) => (order[g.players[a].role] ?? 3) - (order[g.players[b].role] ?? 3));
  $('#sheetList').innerHTML = '<div class="plist">' + ids.map((id) => {
    const p = g.players[id], loc = g.locs?.[id];
    const age = loc ? Math.round((now - loc.t) / 1000) : null;
    const gps = age == null ? 'no GPS yet' : age < 30 ? 'GPS live' : `GPS ${fmt(age * 1000)} ago`;
    const btn = host && playing && p.role === 'runner' ? `<button class="btn small danger" data-catch="${id}">Caught</button>` : '';
    return `<div class="prow"><span class="dot ${p.online === false ? 'off' : ''}"></span>
      <span class="nm">${esc(p.name)}${id === S.me ? ' <span class="muted small">(you)</span>' : ''}<br><span class="muted small">${gps} · 🏃 ${fmtDist(id === S.me ? S.dist : p.dist)}${p.distTotal > (p.dist || 0) + 50 ? ` (${fmtDist(id === S.me ? S.distTotal : p.distTotal)} total)` : ''}</span></span>
      <span class="chip ${p.role || ''}">${p.role || '—'}</span>${btn}</div>`;
  }).join('') + '</div>';
}
function updateHud(g, now) {
  const st = g.state, s = g.settings, role = myRole();
  const pill = $('#rolePill');
  pill.className = 'pill ' + (role || '');
  pill.textContent = role === 'runner' ? 'RUNNER' : role === 'hunter' ? 'HUNTER' : role === 'caught' ? 'CAUGHT' : 'SPECTATOR';
  $('#pingPill').textContent = `Ping ${st.pingIndex || 0}`;
  const inHead = st.phase === 'playing' && now < st.headStartEnds;
  let label, time, status = '';
  const runnersLeft = Object.values(g.players).filter((p) => p.role === 'runner').length;
  if (st.phase === 'ended') { label = 'Round over'; time = '—'; }
  else if (inHead) {
    label = 'Head start'; time = fmt(st.headStartEnds - now);
    status = role === 'runner' ? 'Run and hide! Hunters are waiting.' : 'Hold position. Runners are hiding.';
  } else {
    if (st.endsAt) { label = 'Time left'; time = fmt(st.endsAt - now); }
    else { label = 'Elapsed'; time = fmt(now - st.headStartEnds); }
    const lp = g.ping ? `Last ping ${fmt(now - g.ping.t)} ago` : 'Waiting for first ping';
    status = `${runnersLeft} runner${runnersLeft === 1 ? '' : 's'} left · ${lp}`;
  }
  $('#timerLabel').textContent = label;
  $('#distLine').textContent = ['runner', 'hunter'].includes(role) || S.dist > 0 ? `🏃 ${fmtDist(S.dist)}` : '';
  $('#timer').textContent = time;
  $('#status').textContent = status;

  // runner alerts
  const banners = [];
  if (st.phase === 'playing' && role === 'runner' && S.pos) {
    const dt = st.nextPingAt - now;
    if (s.warnSec > 0 && dt > 0 && dt <= s.warnSec * 1000) {
      banners.push(`<div class="banner warn">📡 Ping in ${Math.ceil(dt / 1000)}s</div>`);
      if (S.warnedPing !== st.pingIndex) { S.warnedPing = st.pingIndex; buzz([150, 80, 150]); beep(660, 2); notify(`📡 Ping in ${Math.ceil(dt / 1000)} s`, 'Hunters are about to see your area', 'pingwarn'); }
    }
    if (!inHead) {
      let d = Infinity;
      for (const [id, p] of Object.entries(g.players)) {
        const l = g.locs?.[id];
        if (id !== S.me && p.role === 'hunter' && l && now - l.t < 60000 && !(p.fx?.silentUntil > now)) d = Math.min(d, dist(S.pos, l));
      }
      const tier = d <= s.near3 && s.near3 > 0 ? 3 : d <= s.near2 && s.near2 > 0 ? 2 : d <= s.near1 && s.near1 > 0 ? 1 : 0;
      if (tier) {
        const hearts = '<span class="heart">♥</span>'.repeat(tier) + '<span class="heart off">♥</span>'.repeat(3 - tier);
        const text = tier === 3 ? `Hunter within ${s.near3} m!` : tier === 2 ? `Hunter within ${s.near2} m` : `Hunter within ${s.near1} m`;
        banners.push(`<div class="banner near t${tier}"><div class="hearts">${hearts}</div>${text}</div>`);
      }
      if (tier > S.lastTier) {
        buzz(tier === 3 ? [500, 120, 500] : 120 * tier); beep(440 + tier * 110, tier); S.lastNearBuzz = now;
        notify('♥'.repeat(tier) + ` Hunter within ${[0, s.near1, s.near2, s.near3][tier]} m`, tier === 3 ? 'Run!' : 'A hunter is getting close', 'near');
      }
      else if (tier === 3 && now - S.lastNearBuzz > 3000) { S.lastNearBuzz = now; buzz([500, 120, 500]); }
      S.lastTier = tier;
    } else S.lastTier = 0;
    if (s.area && dist(S.pos, s.area) > s.area.r) {
      banners.push('<div class="banner danger">🚧 Out of bounds! Hunters can see your exact spot.</div>');
      if (now - S.oobBuzz > 20000) { S.oobBuzz = now; buzz(600); notify('🚧 Out of bounds!', 'Hunters can see your exact spot. Get back inside.', 'oob'); }
    }
  }
  const fz = st.freeze, me = myPlayer();
  if (st.phase === 'playing' && fz && now < fz.until) {
    if (role === 'runner' && S.pos) {
      if (S.freezeT !== fz.t) { S.freezeT = fz.t; S.freezeAnchor = { ...S.pos }; S.freezeBusted = false; S.freezeZoom = true; buzz([700, 150, 700]); beep(300, 3); notify('🧊 FREEZE!', "Don't move for 30 seconds or hunters will see you", 'freeze'); }
      if (!S.freezeBusted && dist(S.pos, S.freezeAnchor) > s.freezeRadius + Math.min(S.pos.acc || 0, 25)) {
        S.freezeBusted = true; buzz(1000);
        S.db.set(path(`players/${S.me}/fx/exposedUntil`), now + 60000);
      }
      if (!S.freezeBusted) {
        const left = Math.max(0, Math.round(s.freezeRadius - dist(S.pos, S.freezeAnchor)));
        banners.push(`<div class="banner freeze">🧊 FREEZE! Stay in the circle: ${fmt(fz.until - now)}<div class="small">${left} m to the edge</div></div>`);
      }
    } else if (role === 'hunter') {
      banners.push(`<div class="banner freeze">🧊 Freeze: runners who move get revealed (${fmt(fz.until - now)})</div>`);
    }
  }
  if (st.phase === 'playing' && role === 'runner' && me?.fx?.exposedUntil > now) {
    banners.push(`<div class="banner danger">🧊 You moved! Hunters can see you: ${fmt(me.fx.exposedUntil - now)}</div>`);
  }
  if (st.phase === 'playing' && role === 'runner' && me?.fx?.trackedUntil > now && S.trackedSeen !== me.fx.trackedUntil) {
    S.trackedSeen = me.fx.trackedUntil; buzz([300, 100, 300]); notify('📍 You are being tracked!', 'A hunter can see your exact spot for 10 s', 'tracked');
  }
  if (st.phase === 'playing' && role === 'runner' && me?.fx?.trackedUntil > now) {
    banners.push('<div class="banner danger">📍 A hunter is tracking you!</div>');
  }
  if (st.phase === 'playing' && role === 'runner' && now < S.radarUntil) {
    banners.push(`<div class="banner info">📡 Radar: ${Math.ceil((S.radarUntil - now) / 1000)} s</div>`);
  }
  if (st.phase === 'playing' && role === 'hunter' && isJammed(g, now)) {
    banners.push("<div class=\"banner warn\">📵 Jammed: you can't see your teammates</div>");
  }
  const invN = Object.keys(me?.inv || {}).length;
  $('#puBtn').textContent = `⚡ ${invN}`;
  show('#puBtn', st.phase === 'playing' && (role === 'runner' || role === 'hunter'));
  if (!$('#puSheet').classList.contains('hidden')) renderPuSheet(g);
  if (st.phase === 'playing' && role === 'hunter' && !inHead && S.pos && s.huntNear > 0) {
    let d = Infinity;
    for (const [id, p] of Object.entries(g.players)) {
      const l = g.locs?.[id];
      if (p.role === 'runner' && l && now - l.t < 60000) d = Math.min(d, dist(S.pos, l));
    }
    if (d <= s.huntNear && now - S.huntNearAt > s.huntNearCd * 60000) {
      S.huntNearAt = now; buzz([200, 80, 200, 80, 200]); beep(990, 2);
      toast(`🎯 A runner is within ${s.huntNear} m!`, 5000);
      notify('🎯 Runner nearby!', `A runner is within ${s.huntNear} m of you`, 'huntnear');
    }
  }
  if (st.phase === 'playing' && role === 'hunter' && inHead) {
    banners.push('<div class="banner info">Wait for the head start to finish</div>');
  }
  $('#banners').innerHTML = banners.join('');
}

// ---------- map ----------
function placeMap(slotId) {
  const slot = document.getElementById(slotId), wrap = $('#mapwrap');
  if (wrap.parentElement !== slot) { slot.appendChild(wrap); S.fitKey = null; }
  if (!S.map) {
    const c = S.pos || DEFAULT_CENTER;
    S.map = L.map('map', { zoomControl: false, fadeAnimation: false }).setView([c.lat, c.lng], 15);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(S.map);
    S.dyn = L.layerGroup().addTo(S.map);
    S.map.on('click', onMapClick);
  }
  setTimeout(() => S.map.invalidateSize(), 60);
}
function onMapClick(e) {
  const g = G(); if (!g) return;
  const p = { lat: e.latlng.lat, lng: e.latlng.lng };
  if (g.state.phase === 'lobby' && isHost()) {
    S.db.set(path('settings/area'), { ...p, r: g.settings.area?.r || 800 });
  } else if (S.fakeGps) {
    if (S.pos) S.heading = (Math.atan2((p.lng - S.pos.lng) * Math.cos(toRad(p.lat)), p.lat - S.pos.lat) * 180 / Math.PI + 360) % 360;
    S.pos = { ...p, acc: 5 }; S.lastWrite.t = 0; publishLoc(S.db.now());
    drawMap(g, S.db.now());
  }
}
// a teammate's position as it was `delay` seconds ago (live when delay is 0)
function teamLoc(g, id, delay, now) {
  if (!delay) return g.locs?.[id] || null;
  const h = S.locHist[id] || [];
  for (let i = h.length - 1; i >= 0; i--) if (h[i].t <= now - delay * 1000) return h[i];
  return null;
}
const teamLabel = (name, l, delay, now) => (delay ? `${name} · ${fmt(now - l.t)} ago` : name);
function isJammed(g, now) {
  if (!S.pos) return false;
  return Object.entries(g.players).some(([id, p]) => {
    const l = g.locs?.[id];
    return p.role === 'runner' && p.fx?.jamUntil > now && l && now - l.t < 60000 && dist(l, S.pos) <= 150;
  });
}
const lbl = (layer, text, cls = '') => layer.bindTooltip(esc(text), { permanent: true, direction: 'top', offset: [0, -8], className: 'lbl ' + cls });
function playerColor(g, id) {
  const ids = Object.keys(g.players).sort();
  return COLORS[ids.indexOf(id) % COLORS.length];
}
function drawMap(g, now) {
  if (!S.map) return;
  const layer = S.dyn; layer.clearLayers();
  const s = g.settings, st = g.state, role = myRole();
  if (s.area) {
    L.circle([s.area.lat, s.area.lng], { radius: s.area.r, color: '#ef4444', weight: 2, dashArray: '8 6', fill: true, fillOpacity: 0.04 }).addTo(layer);
  }
  const fresh = (l) => l && now - l.t < FRESH_MS;

  if (st.phase === 'lobby') {
    for (const [id, p] of Object.entries(g.players)) {
      const l = id === S.me ? S.pos : g.locs?.[id];
      if (!l) continue;
      lbl(L.circleMarker([l.lat, l.lng], { radius: 7, color: '#fff', weight: 2, fillColor: id === S.me ? '#3b82f6' : '#94a3b8', fillOpacity: 1 }).addTo(layer), p.name);
    }
  } else {
    if (st.phase === 'playing') {
      for (const d of Object.values(g.drops || {})) {
        if (d.lat == null || d.takenBy) continue;
        L.circle([d.lat, d.lng], { radius: s.pickupRadius, color: '#f59e0b', weight: 1, dashArray: '3 5', fillOpacity: 0.06, interactive: false }).addTo(layer);
        L.marker([d.lat, d.lng], { icon: L.divIcon({ className: 'drop-ic', html: '⚡', iconSize: [30, 30] }), interactive: false }).addTo(layer);
      }
    }
    const seeAll = role !== 'runner'; // hunters, caught and spectators see the hunter view
    if (seeAll) {
      // ping circles
      for (const [id, c] of Object.entries(g.ping?.circles || {})) {
        const p = g.players[id]; if (!p || c.noSignal) continue;
        const still = p.role === 'runner';
        const col = playerColor(g, id);
        lbl(L.circle([c.lat, c.lng], { radius: c.r, color: col, weight: 2, fillColor: col, fillOpacity: still ? 0.18 : 0.05, opacity: still ? 1 : 0.35 }).addTo(layer),
          p.name + (still ? '' : ' (caught)'));
      }
      // out-of-bounds runners: exact spot
      if (s.area && st.phase === 'playing') {
        for (const [id, p] of Object.entries(g.players)) {
          const l = g.locs?.[id];
          if (p.role === 'runner' && fresh(l) && dist(l, s.area) > s.area.r) {
            lbl(L.circleMarker([l.lat, l.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#ef4444', fillOpacity: 1 }).addTo(layer), `${p.name}: OUT OF BOUNDS`, 'oob');
          }
        }
      }
      // traps (hunters only)
      if (role === 'hunter' || role === 'caught') {
        for (const t of Object.values(g.traps || {})) {
          if (t.lat == null) continue;
          if (t.trig) {
            if (now - t.trig.t < 120000) lbl(L.circleMarker([t.lat, t.lng], { radius: 10, color: '#fff', weight: 3, fillColor: '#ef4444', fillOpacity: 1 }).addTo(layer), `🪤 ${t.trig.name} (${fmt(now - t.trig.t)} ago)`, 'oob');
            continue;
          }
          L.circle([t.lat, t.lng], { radius: s.trapRadius, color: '#a3a3a3', weight: 1, dashArray: '3 4', fillOpacity: 0.05, interactive: false }).addTo(layer);
          L.marker([t.lat, t.lng], { icon: L.divIcon({ className: 'trap-ic', html: '🪤', iconSize: [22, 22] }), interactive: false }).addTo(layer);
        }
      }
      // runners revealed by Freeze, and the Tracker target
      for (const [id, p] of Object.entries(g.players)) {
        const l = g.locs?.[id];
        if (p.role !== 'runner' || !l || st.phase !== 'playing') continue;
        if (p.fx?.exposedUntil > now) lbl(L.circleMarker([l.lat, l.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#38bdf8', fillOpacity: 1 }).addTo(layer), `🧊 ${p.name} moved! ${fmt(p.fx.exposedUntil - now)}`, 'oob');
        else if (id === S.trackPid && now < S.trackUntil) lbl(L.circleMarker([l.lat, l.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#ef4444', fillOpacity: 1 }).addTo(layer), `📍 ${p.name}`, 'oob');
      }
      // fellow hunters, live (if team vision is on)
      for (const [id, p] of Object.entries(g.players)) {
        if (id === S.me || p.role !== 'hunter' || !s.teamVision || (role === 'hunter' && isJammed(g, now))) continue;
        const dl = role === 'hunter' ? s.hunterDelay : 0;
        const l = teamLoc(g, id, dl, now); if (!l) continue;
        lbl(L.circleMarker([l.lat, l.lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#ef4444', fillOpacity: dl || fresh(l) ? 1 : 0.3 }).addTo(layer), teamLabel(p.name, l, dl, now));
      }
    } else {
      // runner: during a freeze, show the circle you must stay in
      if (st.freeze && now < st.freeze.until && S.freezeAnchor && S.freezeT === st.freeze.t && !S.freezeBusted) {
        L.circle([S.freezeAnchor.lat, S.freezeAnchor.lng], { radius: s.freezeRadius, color: '#38bdf8', weight: 3, fillColor: '#38bdf8', fillOpacity: 0.12, interactive: false }).addTo(layer);
        if (S.freezeZoom) { S.freezeZoom = false; S.map.fitBounds(L.latLng(S.freezeAnchor.lat, S.freezeAnchor.lng).toBounds(s.freezeRadius * 5)); }
      }
      // runner: show what the hunters saw of me
      const c = g.ping?.circles?.[S.me];
      if (c && !c.noSignal) {
        lbl(L.circle([c.lat, c.lng], { radius: c.r, color: '#f59e0b', weight: 2, dashArray: '4 6', fillOpacity: 0.08 }).addTo(layer), 'What hunters saw');
      }
      if (now < S.radarUntil) {
        for (const [id, p] of Object.entries(g.players)) {
          const l = g.locs?.[id]; if (p.role !== 'hunter' || !l) continue;
          lbl(L.circleMarker([l.lat, l.lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#ef4444', fillOpacity: 1 }).addTo(layer), `📡 ${p.name}`);
        }
      }
      if (s.teamVision) {
        for (const [id, p] of Object.entries(g.players)) {
          if (id === S.me || p.role !== 'runner') continue;
          const l = teamLoc(g, id, s.runnerDelay, now); if (!l) continue;
          lbl(L.circleMarker([l.lat, l.lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#22c55e', fillOpacity: s.runnerDelay || fresh(l) ? 1 : 0.3 }).addTo(layer), teamLabel(p.name, l, s.runnerDelay, now));
        }
      }
    }
  }
  const sos = st.endReason === 'safety' && st.safety;
  if (sos) {
    const live = g.locs?.[sos.pid];
    const l = live && live.t >= sos.t - 60000 ? live : sos;
    if (l && l.lat != null && sos.pid !== S.me) {
      L.circle([l.lat, l.lng], { radius: 40, color: '#ef4444', weight: 2, fillOpacity: 0.2, className: 'sos-ring' }).addTo(layer);
      lbl(L.circleMarker([l.lat, l.lng], { radius: 11, color: '#fff', weight: 3, fillColor: '#ef4444', fillOpacity: 1 }).addTo(layer), `SOS: ${sos.name}`, 'oob');
    }
  }
  if (S.pos) {
    const col = role === 'runner' ? '#22c55e' : role === 'hunter' ? '#ef4444' : '#3b82f6';
    L.circleMarker([S.pos.lat, S.pos.lng], { radius: 9, color: '#fff', weight: 3, fillColor: col, fillOpacity: 1 }).addTo(layer)
      .bindTooltip('You', { permanent: true, direction: 'top', offset: [0, -8], className: 'lbl' });
  }
  updateHeading();
  // fit to area once per screen/round/area
  const fk = `${S.screen}-${st.round}-${s.area ? s.area.lat + ',' + s.area.lng + ',' + s.area.r : 'none'}`;
  if (fk !== S.fitKey) {
    S.fitKey = fk;
    if (s.area) S.map.fitBounds(L.latLng(s.area.lat, s.area.lng).toBounds(s.area.r * 2.1));
    else if (S.pos) S.map.setView([S.pos.lat, S.pos.lng], 15);
  }
}

// ---------- UI bindings ----------
function bindUi() {
  $('#createBtn').onclick = () => { askNotify(); askCompass(); createGame(); };
  $('#joinBtn').onclick = () => { askNotify(); askCompass(); joinGame(); };
  $('#notifyBtn').onclick = askNotify;
  $('#codeIn').onkeydown = (e) => { if (e.key === 'Enter') joinGame(); };
  $('#leaveBtn').onclick = leaveGame;
  $('#quitBtn').onclick = () => { if (S.tagArmed === -2) { leaveGame(); } else { S.tagArmed = -2; $('#quitBtn').textContent = 'Tap again to leave'; setTimeout(() => { $('#quitBtn').textContent = 'Leave game'; S.tagArmed = 0; }, 3000); } };
  $('#shareBtn').onclick = async () => {
    const url = `${location.origin}${location.pathname}?g=${S.code}${S.db.demo ? '&demo' : ''}`;
    const text = `Join my Manhunt game! Code: ${S.code}`;
    try {
      if (navigator.share) await navigator.share({ title: 'Manhunt', text, url });
      else { await navigator.clipboard.writeText(`${text} ${url}`); toast('Invite link copied'); }
    } catch {}
  };
  $('#playerList').onclick = (e) => { const r = e.target.closest('[data-pid]'); if (r) onPlayerTap(r.dataset.pid); };
  $('#shuffleBtn').onclick = shuffle;
  $('#areaR').oninput = () => { $('#areaRVal').textContent = $('#areaR').value + ' m'; };
  $('#areaR').onchange = () => { const a = G()?.settings.area; if (a) S.db.set(path('settings/area/r'), +$('#areaR').value); };
  $('#areaMeBtn').onclick = () => {
    if (!S.pos) return toast('No GPS position yet');
    S.db.set(path('settings/area'), { lat: S.pos.lat, lng: S.pos.lng, r: G().settings.area?.r || 800 });
  };
  $('#startBtn').onclick = () => { askNotify(); startGame(false); };
  $('#centerBtn').onclick = () => { askCompass(); if (S.pos && S.map) S.map.setView([S.pos.lat, S.pos.lng], Math.max(S.map.getZoom(), 16)); };
  $('#playersBtn').onclick = () => show('#sheet', true);
  $('#sheetClose').onclick = () => show('#sheet', false);
  $('#sheetList').onclick = (e) => { const b = e.target.closest('[data-catch]'); if (b) markCaught(b.dataset.catch); };
  $('#endRoundBtn').onclick = () => endGame('host');
  $('#puBtn').onclick = () => { S.pickTracker = null; renderPuSheet(G()); show('#puSheet', true); };
  $('#puClose').onclick = () => { S.pickTracker = null; show('#puSheet', false); };
  $('#puList').onclick = (e) => {
    const u = e.target.closest('[data-use]'); if (u) return usePu(u.dataset.use);
    const t = e.target.closest('[data-track]');
    if (t) { if (!t.dataset.track) { S.pickTracker = null; renderPuSheet(G()); } else usePu(S.pickTracker, t.dataset.track); }
  };
  $('#sosBtn').onclick = () => {
    if (Date.now() - S.sosArmed < 4000) { S.sosArmed = 0; $('#sosBtn').classList.remove('armed'); safetyStop(); return; }
    S.sosArmed = Date.now(); $('#sosBtn').classList.add('armed');
    toast('Tap SOS again to stop the game and share your location with everyone', 4000);
    setTimeout(() => { if (Date.now() - S.sosArmed >= 3900) $('#sosBtn').classList.remove('armed'); }, 4000);
  };
  $('#tagBtn').onclick = () => {
    if (Date.now() - S.tagArmed < 3000) { S.tagArmed = 0; $('#tagBtn').textContent = "I'm tagged"; markCaught(S.me); return; }
    S.tagArmed = Date.now();
    $('#tagBtn').textContent = 'Tap again to confirm';
    setTimeout(() => { if (Date.now() - S.tagArmed >= 2900) $('#tagBtn').textContent = "I'm tagged"; }, 3000);
  };
  $('#nextRoundBtn').onclick = () => startGame(true);
  $('#toLobbyBtn').onclick = () => S.db.update(path('state'), { phase: 'lobby' });
  $('#endClose').onclick = () => { S.endDismissed = G()?.state.round; show('#endOverlay', false); };
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
  // when a new version takes over, reload once so you're running it
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded && !S.code) { reloaded = true; location.reload(); } });
}
// show unexpected errors instead of failing silently
window.addEventListener('unhandledrejection', (e) => toast('Error: ' + (e.reason?.message || e.reason), 8000));
window.addEventListener('error', (e) => toast('Error: ' + e.message, 8000));
boot();
