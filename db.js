// Tiny database layer. Uses Firebase Realtime Database when firebase-config.js
// is filled in, otherwise a local "demo" backend shared between tabs of this browser.
import { FIREBASE_CONFIG } from './firebase-config.js';

const FB_VER = '13.5.0';

export async function initDb() {
  const params = new URLSearchParams(location.search);
  const hasConfig = FIREBASE_CONFIG && FIREBASE_CONFIG.databaseURL && !String(FIREBASE_CONFIG.databaseURL).includes('PASTE');
  if (params.has('demo') || !hasConfig) return localBackend();
  return firebaseBackend(FIREBASE_CONFIG);
}

async function firebaseBackend(cfg) {
  const app = await import(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app.js`);
  const d = await import(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-database.js`);
  const db = d.getDatabase(app.initializeApp(cfg));
  const r = (p) => d.ref(db, p);
  let offset = 0;
  d.onValue(r('.info/serverTimeOffset'), (s) => { offset = s.val() || 0; });
  return {
    demo: false,
    now: () => Date.now() + offset,
    listen: (p, cb) => d.onValue(r(p), (s) => cb(s.val())),
    get: async (p) => (await d.get(r(p))).val(),
    set: (p, v) => d.set(r(p), v),
    update: (p, v) => d.update(r(p), v),
    remove: (p) => d.remove(r(p)),
    push: (p, v) => d.push(r(p), v),
    async transaction(p, fn) {
      const res = await d.runTransaction(r(p), fn, { applyLocally: false });
      return { committed: res.committed, value: res.snapshot.val() };
    },
    onConnected(cb) { return d.onValue(r('.info/connected'), (s) => cb(!!s.val())); },
    onDisconnectSet: (p, v) => d.onDisconnect(r(p)).set(v),
  };
}

// ---- Demo backend: localStorage + BroadcastChannel, same API ----
function localBackend() {
  const KEY = 'mh-demo-db';
  const ch = 'BroadcastChannel' in window ? new BroadcastChannel('mh-demo') : null;
  const subs = new Set();
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const notifyAll = () => setTimeout(() => subs.forEach((s) => s.fire()), 0);
  if (ch) ch.onmessage = notifyAll;
  window.addEventListener('storage', (e) => { if (e.key === KEY) notifyAll(); });
  const prune = (o) => {
    if (!o || typeof o !== 'object') return o;
    for (const k of Object.keys(o)) {
      o[k] = prune(o[k]);
      if (o[k] === null || o[k] === undefined || (typeof o[k] === 'object' && !Object.keys(o[k]).length)) delete o[k];
    }
    return o;
  };
  const save = (tree) => {
    localStorage.setItem(KEY, JSON.stringify(prune(tree) || {}));
    notifyAll();
    ch && ch.postMessage(1);
  };
  const parts = (p) => p.split('/').filter(Boolean);
  const getAt = (tree, p) => parts(p).reduce((o, k) => (o == null ? null : (o[k] ?? null)), tree);
  const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  const setAt = (tree, p, v) => {
    const ks = parts(p);
    if (!ks.length) return clone(v) || {};
    let o = tree;
    for (let i = 0; i < ks.length - 1; i++) {
      if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {};
      o = o[ks[i]];
    }
    const last = ks[ks.length - 1];
    if (v === null || v === undefined) delete o[last]; else o[last] = clone(v);
    return tree;
  };
  const api = {
    demo: true,
    now: () => Date.now(),
    listen(p, cb) {
      const sub = {
        last: undefined,
        fire() {
          const j = JSON.stringify(getAt(load(), p));
          if (j !== this.last) { this.last = j; cb(JSON.parse(j)); }
        },
      };
      subs.add(sub);
      setTimeout(() => sub.fire(), 0);
      return () => subs.delete(sub);
    },
    get: async (p) => clone(getAt(load(), p)),
    set: async (p, v) => save(setAt(load(), p, v)),
    async update(p, obj) {
      // same rule as Firebase: no key may be inside another key of the same update
      const ks = Object.keys(obj);
      for (const a of ks) for (const b of ks) if (a !== b && b.startsWith(a + '/')) throw new Error(`update(): path ${a} is an ancestor of ${b}`);
      for (const [k, v] of Object.entries(obj)) if (v === undefined || JSON.stringify(v ?? null).includes('undefined')) throw new Error(`update(): undefined value at ${k}`);
      let tree = load();
      for (const [k, v] of Object.entries(obj)) tree = setAt(tree, p + '/' + k, v);
      save(tree);
    },
    remove: async (p) => save(setAt(load(), p, null)),
    async push(p, v) {
      const key = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      save(setAt(load(), p + '/' + key, v));
      return { key };
    },
    async transaction(p, fn) {
      const tree = load();
      const cur = clone(getAt(tree, p));
      const nv = fn(cur);
      if (nv === undefined) return { committed: false, value: cur };
      save(setAt(tree, p, nv));
      return { committed: true, value: clone(nv) };
    },
    onConnected(cb) { setTimeout(() => cb(true), 0); return () => {}; },
    onDisconnectSet: async () => {},
  };
  return api;
}
