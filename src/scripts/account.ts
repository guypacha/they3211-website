// Site accounts: Firebase Auth (username + password) + Firestore roles.
// Config comes from PUBLIC_FIREBASE_* env vars at build time. Without them,
// accounts are switched off and the pages say "coming soon".
import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, signOut, deleteUser, EmailAuthProvider, reauthenticateWithCredential,
  verifyBeforeUpdateEmail, sendPasswordResetEmail, type Auth, type User,
} from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch,
  collection, getDocs, query, orderBy, serverTimestamp, Timestamp, type Firestore,
} from 'firebase/firestore';

const env = import.meta.env;
const useEmulator = env.PUBLIC_USE_EMULATOR === 'true';
const config = {
  apiKey: env.PUBLIC_FIREBASE_API_KEY || (useEmulator ? 'demo-key' : ''),
  authDomain: env.PUBLIC_FIREBASE_AUTH_DOMAIN || '',
  projectId: useEmulator ? 'demo-they3211' : env.PUBLIC_FIREBASE_PROJECT_ID || '',
  appId: env.PUBLIC_FIREBASE_APP_ID || '',
};
export const enabled = Boolean(config.apiKey && config.projectId);

let app: FirebaseApp, auth: Auth, db: Firestore;
if (enabled) {
  app = initializeApp(config);
  auth = getAuth(app);
  db = getFirestore(app);
  if (useEmulator) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
}

export type Role = 'student' | 'mentor' | 'admin';
export const isStaff = (r?: Role) => r === 'mentor' || r === 'admin';
export type Profile = { uid: string; username: string; name: string; role: Role; disabled?: boolean };

// Usernames are turned into a private, never-mailed address, so minors need no email.
const DOMAIN = 'accounts.they3211.invalid';
export const cleanUsername = (u: string) => u.trim().toLowerCase();
export const validUsername = (u: string) => /^[a-z0-9._-]{3,20}$/.test(u);
const emailOf = (u: string) => `${cleanUsername(u)}@${DOMAIN}`;

// Small cache so the nav can show "hello, name" without loading Firebase on every page.
const KEY = 'y3211-account';
function remember(p: Profile | null) {
  try { p ? localStorage.setItem(KEY, JSON.stringify({ name: p.name, role: p.role })) : localStorage.removeItem(KEY); } catch {}
}

export async function loadProfile(u: User): Promise<Profile | null> {
  const s = await getDoc(doc(db, 'users', u.uid));
  if (!s.exists()) return null;
  const p = { uid: u.uid, ...(s.data() as Omit<Profile, 'uid'>) };
  remember(p.disabled ? null : p);
  return p;
}

export function watch(cb: (p: Profile | null) => void) {
  if (!enabled) { cb(null); return () => {}; }
  return onAuthStateChanged(auth, async u => {
    if (!u) { remember(null); cb(null); return; }
    try { cb(await loadProfile(u)); } catch { cb(null); }
  });
}

// Log in with a username, or with the email the account confirmed (needed once an email is confirmed).
export async function login(id: string, password: string) {
  id = id.trim();
  const viaEmail = id.includes('@');
  let cred;
  try { cred = await signInWithEmailAndPassword(auth, viaEmail ? id : emailOf(id), password); }
  catch (e: any) {
    if (!viaEmail && ['auth/invalid-credential', 'auth/user-not-found', 'auth/wrong-password'].includes(e?.code)) {
      const u = await getDoc(doc(db, 'usernames', cleanUsername(id))).catch(() => null);
      if (u?.data()?.hasEmail) throw Object.assign(new Error('use email'), { code: 'app/use-email' });
    }
    throw e;
  }
  const p = await loadProfile(cred.user);
  if (!p || p.disabled) { await signOut(auth); remember(null); throw Object.assign(new Error('disabled'), { code: 'app/disabled' }); }
  return p;
}

// ---- email: required for mentors and admins, optional for students ----
const realEmail = (u: User | null) => (u?.email && !u.email.endsWith('@' + DOMAIN) ? u.email : null);
export function emailState() {
  const u = enabled ? auth.currentUser : null;
  return { email: realEmail(u), verified: !!(realEmail(u) && u!.emailVerified) };
}
// Sends a confirmation link. The account's login email changes only after the link is opened.
export async function addEmail(email: string, password: string, username: string) {
  const u = auth.currentUser!;
  await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email!, password));
  try { await verifyBeforeUpdateEmail(u, email.trim(), { url: location.href }); }
  catch (e: any) { if (e?.code === 'auth/email-already-in-use') throw Object.assign(new Error('used'), { code: 'app/email-used' }); throw e; }
  // So the login page can say "log in with your email" once the link is opened.
  await updateDoc(doc(db, 'usernames', cleanUsername(username)), { hasEmail: true }).catch(() => {});
}
export const resetPassword = (email: string) => sendPasswordResetEmail(auth, email.trim());
export const refreshUser = async () => { if (auth.currentUser) { await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); } };

export async function logout() { remember(null); if (enabled) await signOut(auth); }

export async function readInvite(code: string) {
  const s = await getDoc(doc(db, 'invites', code.trim().toUpperCase()));
  if (!s.exists()) return null;
  const d = s.data() as { role: Role; name: string; usedBy: string | null; expiresAt?: Timestamp };
  const expired = !!d.expiresAt && d.expiresAt.toMillis() < Date.now();
  return { ...d, used: !!d.usedBy, expired };
}

export async function usernameFree(username: string) {
  return !(await getDoc(doc(db, 'usernames', cleanUsername(username)))).exists();
}

export async function signup(code: string, username: string, password: string, name: string) {
  code = code.trim().toUpperCase();
  username = cleanUsername(username);
  const inv = await readInvite(code);
  if (!inv) throw Object.assign(new Error('no invite'), { code: 'app/no-invite' });
  if (inv.used) throw Object.assign(new Error('used'), { code: 'app/invite-used' });
  if (inv.expired) throw Object.assign(new Error('expired'), { code: 'app/invite-expired' });
  if (!validUsername(username)) throw Object.assign(new Error('bad username'), { code: 'app/bad-username' });
  if (!(await usernameFree(username))) throw Object.assign(new Error('taken'), { code: 'app/username-taken' });
  const cred = await createUserWithEmailAndPassword(auth, emailOf(username), password);
  const uid = cred.user.uid;
  const b = writeBatch(db);
  b.set(doc(db, 'users', uid), { username, name: name.trim(), role: inv.role, invite: code, createdAt: serverTimestamp() });
  b.set(doc(db, 'usernames', username), { uid });
  b.update(doc(db, 'invites', code), { usedBy: uid });
  try { await b.commit(); }
  catch (e) { await deleteUser(cred.user).catch(() => {}); throw e; } // don't leave a half-made account
  return loadProfile(cred.user);
}

// ---- mentor tools ----
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newCode(n = 10) {
  const a = new Uint32Array(n); crypto.getRandomValues(a);
  return Array.from(a, x => ALPHA[x % ALPHA.length]).join('');
}
export async function createInvite(role: Role, name: string) {
  const code = newCode();
  const expiresAt = Timestamp.fromMillis(Date.now() + 14 * 864e5); // codes work for 14 days
  await setDoc(doc(db, 'invites', code), { role, name: name.trim(), createdBy: auth.currentUser!.uid, createdAt: serverTimestamp(), usedBy: null, expiresAt });
  return code;
}
export async function listInvites() {
  const s = await getDocs(query(collection(db, 'invites'), orderBy('createdAt', 'desc')));
  return s.docs.map(d => ({ code: d.id, ...(d.data() as { role: Role; name: string; usedBy: string | null; expiresAt?: Timestamp }) }));
}
export const deleteInvite = (code: string) => deleteDoc(doc(db, 'invites', code));
export async function listMembers() {
  const s = await getDocs(query(collection(db, 'users'), orderBy('createdAt', 'asc')));
  return s.docs.map(d => ({ uid: d.id, ...(d.data() as Omit<Profile, 'uid'>) }));
}
export const setMember = (uid: string, data: { role?: Role; disabled?: boolean }) => updateDoc(doc(db, 'users', uid), data);
export const rename = (name: string) => updateDoc(doc(db, 'users', auth.currentUser!.uid), { name: name.trim() });

// ---- training-ground progress ----
export type Progress = { uid: string; m: Record<string, { stars: number; n: number; at?: Timestamp; s?: Timestamp }>; lic?: Record<string, { by: string; at: Timestamp }>; updatedAt?: Timestamp; xp?: number; eq?: Record<string, string> };
export async function listProgress(): Promise<Progress[]> {
  const s = await getDocs(collection(db, 'progress'));
  return s.docs.map(d => ({ uid: d.id, ...(d.data() as Omit<Progress, 'uid'>) }));
}
export async function myProgress(): Promise<Progress | null> {
  const u = auth.currentUser; if (!u) return null;
  const s = await getDoc(doc(db, 'progress', u.uid));
  return s.exists() ? { uid: u.uid, ...(s.data() as Omit<Progress, 'uid'>) } : null;
}

// Staff: approve (or take back) a license after checking it in the workshop.
export async function setLicense(uid: string, id: string, ok: boolean) {
  const { deleteField } = await import('firebase/firestore');
  await updateDoc(doc(db, 'progress', uid), { [`lic.${id}`]: ok ? { by: auth.currentUser!.uid, at: serverTimestamp() } : deleteField(), licLast: id });
}
// ---- XP and leaderboard ----
// Staff: keep the saved XP total and the leaderboard row equal to the stars (for accounts saved before XP existed,
// or after a name or role change). The rules only let staff write these two fields.
export async function fixXp(uid: string, xp: number, name: string, student: boolean, hasRank: boolean, eq: Record<string, string> = {}) {
  const b = writeBatch(db);
  b.update(doc(db, 'progress', uid), { xp });
  if (student) b.set(doc(db, 'ranks', uid), { n: name.split(' ')[0], xp, eq });
  else if (hasRank) b.delete(doc(db, 'ranks', uid));
  await b.commit();
}
export async function listRanks(): Promise<Record<string, { n: string; xp: number; eq?: Record<string, string> }>> {
  const s = await getDocs(collection(db, 'ranks'));
  return Object.fromEntries(s.docs.map(d => [d.id, d.data() as { n: string; xp: number; eq?: Record<string, string> }]));
}
export const deleteRank = (uid: string) => deleteDoc(doc(db, 'ranks', uid));
// Admin: publish the mission list that the security rules check against.
export async function publishMissions(data: { prev: Record<string, string>; min: Record<string, number>; lic: Record<string, boolean>; world: Record<string, string> }) {
  await setDoc(doc(db, 'config', 'missions'), { prev: data.prev, min: data.min, lic: data.lic, world: data.world });
}
// Admin: publish the shop catalog (prices, box odds and contents) that the rules check purchases against.
export async function publishShop(data: object) { await setDoc(doc(db, 'config', 'shop'), data); }
export async function readShop() { const s = await getDoc(doc(db, 'config', 'shop')); return s.exists() ? s.data() : null; }
export async function readMissions() { const s = await getDoc(doc(db, 'config', 'missions')); return s.exists() ? s.data() : null; }
