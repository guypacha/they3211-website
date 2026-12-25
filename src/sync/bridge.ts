// Training-ground account bridge, loaded by /train/app (both languages) and /train/electrical as /train/sync.js.
// The electrical course saves its lessons as ec_<id>, so they never mix with the playground's missions.
// Exposes window.Y3211Sync for the app:
//   ready:  Promise<null | { name, role, m: {id: {stars, n}}, lic: {id: true}, open: [ids] }>   null = guest, play locally
//           open = every mission id the rules accept (the list an admin published)
//   start(id):          stamp "mission opened" on the server (needed before finish)
//   finish(id, stars):  save a finished mission; the security rules accept it only if it is
//                       unlocked, took at least the minimum time, and has 1-3 stars. -> 'ok' | 'rejected' | 'offline'
//                       Also updates the XP total and, for students, the leaderboard row (same batch).
//   ranks():            leaderboard: { top: [{ n, xp, eq, me }], me: number | null (my place), mine: boolean }
//   buy(id):            buy one shop item with coins (coins = xp - spent)                -> 'ok' | 'rejected' | 'offline'
//   openBox(kind):      'box' (paid) or 'free' (one per level). Contents = hash(uid:boxNumber), same as the rules.
//                       -> { item, dup, inv, spent, boxes, free } | { error }
//   equip(eq):          change the outfit { av, hat, frame, color, fx } (owned items only) -> 'ok' | 'rejected' | 'offline'
// When logged in, the account (not localStorage) decides what is done and unlocked.
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, serverTimestamp, writeBatch, collection, query, orderBy, limit, where, getDocs, getCount, type Timestamp } from 'firebase/firestore/lite';

declare const __CFG__: { apiKey: string; authDomain: string; projectId: string; appId: string; emulator: boolean };
type Entry = { stars: number; n: number; at?: Timestamp; s?: Timestamp };
type Eq = Record<string, string>;
type State = { name: string; role: string; open: string[]; m: Record<string, Entry>; lic: Record<string, unknown>; xp: number;
  inv: Record<string, boolean>; spent: number; boxes: number; free: number; eq: Eq };
type Shop = { price: Record<string, number>; refund: Record<string, number>; box: number; odds: number[]; tiers: Record<string, string[]>; base: string[] };
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
async function roll(shop: Shop, seed: string, k: number) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${seed}:${k}`)));
  const h = btoa(String.fromCharCode(...d)), n = (i: number) => B64.indexOf(h[i]) * 64 + B64.indexOf(h[i + 1]);
  const r = n(0) % 100, o = shop.odds, t = r < o[0] ? 0 : r < o[1] ? 1 : r < o[2] ? 2 : 3, T = shop.tiers[String(t)];
  return T[n(2) % T.length];
}
const lvStart = (n: number) => 100 * (n - 1) + 25 * (n - 1) * (n - 2);
const pts = (e?: { stars: number }) => (e ? 10 + 30 * e.stars : 0);
const firstName = (n: string) => n.split(' ')[0];

const cfg = __CFG__;
let resolveReady: (v: State | null) => void;
const ready = new Promise<State | null>(r => (resolveReady = r));
let uid = '', state: State | null = null;
const starts: Record<string, Timestamp> = {};
const api = {
  ready,
  async start(id: string) {
    if (!uid) return false;
    try { await setDoc(doc(db, 'progress', uid, 'starts', id), { at: serverTimestamp() }); starts[id] = (await getDoc(doc(db, 'progress', uid, 'starts', id))).data()!.at; return true; }
    catch { return false; }
  },
  async finish(id: string, stars: number): Promise<'ok' | 'rejected' | 'offline'> {
    if (!uid || !state) return 'offline';
    const old = state.m[id];
    const s = starts[id] ?? (await getDoc(doc(db, 'progress', uid, 'starts', id)).then(d => d.data()?.at).catch(() => undefined));
    if (!s) return 'rejected';
    const e = { stars: Math.max(old?.stars || 0, Math.min(3, Math.max(1, Math.round(stars)))), n: (old?.n || 0) + 1, at: serverTimestamp(), s };
    // Start from the saved total (a mentor may have re-counted it since this page loaded).
    const saved = await getDoc(doc(db, 'progress', uid)).then(d => d.data()?.xp).catch(() => undefined);
    if (typeof saved === 'number') state.xp = saved;
    const xp = state.xp + pts(e) - pts(old);
    try {
      const b = writeBatch(db);
      b.update(doc(db, 'progress', uid), { [`m.${id}`]: e, last: id, updatedAt: serverTimestamp(), xp });
      if (state.role === 'student') b.set(doc(db, 'ranks', uid), { n: firstName(state.name), xp, eq: state.eq });
      await b.commit(); state.m[id] = { stars: e.stars, n: e.n }; state.xp = xp; return 'ok';
    } catch (x: any) { if (x?.code !== 'permission-denied') return 'offline'; }
    // Older security rules (before XP was tracked) refuse the xp field: save the mission alone.
    try { await updateDoc(doc(db, 'progress', uid), { [`m.${id}`]: e, last: id, updatedAt: serverTimestamp() }); state.m[id] = { stars: e.stars, n: e.n }; return 'ok'; }
    catch (x: any) { return x?.code === 'permission-denied' ? 'rejected' : 'offline'; }
  },
  async ranks() {
    if (!uid || !state) return null;
    try {
      const top = (await getDocs(query(collection(db, 'ranks'), orderBy('xp', 'desc'), limit(10)))).docs.map(d => ({ n: d.data().n as string, xp: d.data().xp as number, eq: (d.data().eq || {}) as Eq, me: d.id === uid }));
      const mine = state.role === 'student';
      const me = mine ? (await getCount(query(collection(db, 'ranks'), where('xp', '>', state.xp)))).data().count + 1 : null;
      return { top, me, mine };
    } catch { return null; }
  },
  async buy(id: string): Promise<'ok' | 'rejected' | 'offline'> {
    if (!uid || !state) return 'offline';
    try {
      await sync(); const sh = await shopCfg(); const p = sh.price[id];
      if (!p || state.inv[id] || state.spent + p > state.xp) return 'rejected';
      const inv = { ...state.inv, [id]: true }, spent = state.spent + p;
      await updateDoc(doc(db, 'progress', uid), { inv, spent, op: 'buy', item: id });
      Object.assign(state, { inv, spent }); return 'ok';
    } catch (x: any) { return x?.code === 'permission-denied' ? 'rejected' : 'offline'; }
  },
  async openBox(kind: 'box' | 'free') {
    if (!uid || !state) return { error: 'offline' };
    try {
      await sync(); const sh = await shopCfg();
      if (kind === 'box' && state.spent + sh.box > state.xp) return { error: 'rejected' };
      let lv = 1; while (lv < 12 && state.xp >= lvStart(lv + 1)) lv++;
      if (kind === 'free' && state.free + 1 > lv - 1) return { error: 'rejected' };
      const item = await roll(sh, uid, state.boxes), dup = !!state.inv[item];
      const inv = dup ? state.inv : { ...state.inv, [item]: true };
      const spent = state.spent + (kind === 'box' ? sh.box : 0) - (dup ? sh.refund[item] : 0);
      const boxes = state.boxes + 1, free = state.free + (kind === 'free' ? 1 : 0);
      await updateDoc(doc(db, 'progress', uid), { inv, spent, boxes, free, op: kind, item });
      Object.assign(state, { inv, spent, boxes, free });
      return { item, dup, inv, spent, boxes, free };
    } catch (x: any) { return { error: x?.code === 'permission-denied' ? 'rejected' : 'offline' }; }
  },
  async equip(eq: Eq): Promise<'ok' | 'rejected' | 'offline'> {
    if (!uid || !state) return 'offline';
    const clean: Eq = {}; for (const k of ['av', 'hat', 'frame', 'color', 'fx']) clean[k] = String(eq[k] || '');
    try {
      await sync();
      const b = writeBatch(db);
      b.update(doc(db, 'progress', uid), { eq: clean });
      if (state.role === 'student') b.set(doc(db, 'ranks', uid), { n: firstName(state.name), xp: state.xp, eq: clean });
      await b.commit(); state.eq = clean; return 'ok';
    } catch (x: any) { return x?.code === 'permission-denied' ? 'rejected' : 'offline'; }
  },
};
(window as any).Y3211Sync = api;
let shopCache: Shop | null = null;
async function shopCfg(): Promise<Shop> {
  if (!shopCache) { const d = await getDoc(doc(db, 'config', 'shop')); if (!d.exists()) throw { code: 'permission-denied' }; shopCache = d.data() as Shop; }
  return shopCache;
}
// Re-read the saved totals before a purchase (another tab or a mentor may have changed them).
async function sync() {
  const d = (await getDoc(doc(db, 'progress', uid))).data() || {};
  Object.assign(state!, { xp: typeof d.xp === 'number' ? d.xp : state!.xp, inv: d.inv || {}, spent: d.spent || 0, boxes: d.boxes || 0, free: d.free || 0, eq: d.eq || {} });
}

let db: ReturnType<typeof getFirestore>;
if (!(cfg.apiKey && cfg.projectId)) resolveReady!(null);
else {
  const app = initializeApp(cfg);
  const auth = getAuth(app); db = getFirestore(app);
  if (cfg.emulator) { connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', 8080); }
  let first = true;
  onAuthStateChanged(auth, async u => {
    if (!first) { location.reload(); return; }   // logged in or out in another tab
    first = false;
    if (!u) return resolveReady(null);
    try {
      // Until the admin publishes the mission list (and the new security rules are in), keep playing locally.
      const cfgDoc = await getDoc(doc(db, 'config', 'missions')).catch(() => null);
      if (!cfgDoc?.exists()) return resolveReady(null);
      const p = await getDoc(doc(db, 'users', u.uid));
      if (!p.exists() || p.data().disabled) return resolveReady(null);
      const ref = doc(db, 'progress', u.uid);
      let pr = await getDoc(ref);
      if (!pr.exists()) { await setDoc(ref, { m: {}, lic: {}, updatedAt: serverTimestamp() }); pr = await getDoc(ref); }
      const d = pr.data()!;
      uid = u.uid;
      state = { name: p.data().name, role: p.data().role, open: Object.keys(cfgDoc.data()!.prev || {}), m: d.m || {}, lic: d.lic || {}, xp: typeof d.xp === 'number' ? d.xp : 0,
        inv: d.inv || {}, spent: d.spent || 0, boxes: d.boxes || 0, free: d.free || 0, eq: d.eq || {} };
      resolveReady(state);
    } catch { resolveReady(null); }
  });
}
