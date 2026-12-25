// Online copy of the list in Cloud Firestore, over its REST API.
// The device copy is always written first, so nothing here can block reading or editing.
// Each title has a `rev` (time of its last change). When two devices changed the same title, the newer rev wins.
import { firebaseConfig as cfg } from './firebase-config.js';
import { cleanEntries } from './core.js';

const KEY = 'manga-list:account';
export const configured = !!(cfg.apiKey && cfg.projectId);
const AUTH = 'https://identitytoolkit.googleapis.com/v1/accounts:';
const TOKEN = 'https://securetoken.googleapis.com/v1/token';
const DOCS = `projects/${cfg.projectId}/databases/(default)/documents`;
const STORE = 'https://firestore.googleapis.com/v1/';
const PAGE = 300, BATCH = 200;

let user = null;
try { user = JSON.parse(localStorage.getItem(KEY)); } catch { /* signed out */ }
let access = null; // { token, until }, kept in memory only
export const account = () => user;

const fail = (message, code) => Object.assign(new Error(message), { code });
async function post(url, body, headers = {}) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers, body }); }
  catch { throw fail('No connection to the online database.', 'offline'); }
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const e = (Array.isArray(data) ? data[0] : data)?.error;
    throw fail(e?.message || `Error ${r.status}`, r.status);
  }
  return data;
}
const json = (url, body, headers) => post(url, JSON.stringify(body), { 'Content-Type': 'application/json', ...headers });

/* ---------- account ---------- */
export async function signIn(email, password) {
  let r;
  try { r = await json(`${AUTH}signInWithPassword?key=${cfg.apiKey}`, { email, password, returnSecureToken: true }); }
  catch (err) {
    if (err.code === 'offline') throw fail('You need internet to sign in.');
    if (/INVALID_LOGIN|INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_EMAIL/.test(err.message)) throw fail('That email and password do not match. Check them and try again.');
    if (/TOO_MANY/.test(err.message)) throw fail('Too many tries. Wait a few minutes, then try again.');
    throw fail(`Sign-in failed: ${err.message}`);
  }
  access = { token: r.idToken, until: Date.now() + (r.expiresIn - 120) * 1000 };
  user = { uid: r.localId, email: r.email, refresh: r.refreshToken };
  localStorage.setItem(KEY, JSON.stringify(user));
}
export const resetPassword = email => json(`${AUTH}sendOobCode?key=${cfg.apiKey}`, { requestType: 'PASSWORD_RESET', email });
export function signOut() { user = access = null; localStorage.removeItem(KEY); }

async function bearer() {
  if (!access || Date.now() > access.until) {
    try {
      const r = await post(`${TOKEN}?key=${cfg.apiKey}`, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: user.refresh }));
      access = { token: r.id_token, until: Date.now() + (r.expires_in - 120) * 1000 };
      user = { ...user, refresh: r.refresh_token };
      localStorage.setItem(KEY, JSON.stringify(user));
    } catch (err) {
      if (/TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_DISABLED|USER_NOT_FOUND/.test(err.message)) throw fail('Your sign-in ended. Sign in again to keep syncing.', 'signin');
      throw err;
    }
  }
  return { Authorization: `Bearer ${access.token}` };
}

/* ---------- sync ---------- */
// db.sync = { uid, cursor: server time of the last full download, base: { id: rev the server has }, gone: { id: time removed here } }
export function prepare(db) {
  if (user && db.sync?.uid !== user.uid) db.sync = { uid: user.uid, cursor: '', base: {}, gone: {} };
}
export function pending(db) {
  if (!db.sync) return 0;
  return db.entries.filter(e => db.sync.base[e.id] !== e.rev).length + Object.keys(db.sync.gone).length;
}

// Applies one change from the server. Returns true when the list on this device changed.
function apply(db, id, remote) {
  const s = db.sync, i = db.entries.findIndex(e => e.id === id), mine = db.entries[i];
  if (remote.deleted) {
    delete s.base[id]; delete s.gone[id];
    if (!mine || mine.rev >= remote.rev) return false; // edited here after the delete: keep it and upload again
    db.entries.splice(i, 1);
    return true;
  }
  s.base[id] = remote.rev;
  if (!mine) {
    if (s.gone[id] >= remote.rev) return false; // removed here since, so the removal is uploaded next
    delete s.gone[id];
    db.entries.push(remote.entry);
    return true;
  }
  if (remote.rev <= mine.rev) return false;
  db.entries[i] = remote.entry;
  return true;
}

async function pull(db, still) {
  const s = db.sync;
  // Step back two minutes from the last check so a write that landed out of order is never missed.
  let from = s.cursor ? new Date(Date.parse(s.cursor) - 120000).toISOString() : '1970-01-01T00:00:00Z';
  let changed = false, after = null, readTime = '';
  for (;;) {
    const order = [{ field: { fieldPath: 'synced' } }, { field: { fieldPath: '__name__' } }];
    const reply = await json(`${STORE}${DOCS}/users/${s.uid}:runQuery`, { structuredQuery: {
      from: [{ collectionId: 'entries' }], orderBy: order, limit: PAGE,
      where: { fieldFilter: { field: { fieldPath: 'synced' }, op: 'GREATER_THAN', value: { timestampValue: from } } },
      ...(after && { startAt: { before: false, values: after } }),
    } }, await bearer());
    if (!still()) return changed;
    readTime ||= reply[0]?.readTime || '';
    const rows = reply.filter(r => r.document);
    for (const { document: d } of rows) {
      const f = d.fields, id = d.name.split('/').pop(), rev = +f.rev?.integerValue || 0;
      let entry;
      if (!f.deleted?.booleanValue) {
        try { [entry] = cleanEntries([{ ...JSON.parse(f.json.stringValue), id, rev }]); } catch { /* unreadable */ }
        if (!entry) continue;
      }
      changed = apply(db, id, { rev, entry, deleted: !entry }) || changed;
    }
    if (rows.length < PAGE) { s.cursor = readTime || s.cursor; return changed; }
    const last = rows.at(-1).document;
    after = [last.fields.synced, { referenceValue: last.name }];
  }
}

async function push(db, still) {
  const s = db.sync;
  const jobs = [
    ...db.entries.filter(e => s.base[e.id] !== e.rev).map(e => ({ id: e.id, rev: e.rev, json: JSON.stringify(e) })),
    ...Object.entries(s.gone).map(([id, rev]) => ({ id, rev, deleted: true })),
  ];
  for (let i = 0; i < jobs.length; i += BATCH) {
    const part = jobs.slice(i, i + BATCH);
    await json(`${STORE}${DOCS}:commit`, { writes: part.map(j => ({
      update: { name: `${DOCS}/users/${s.uid}/entries/${j.id}`, fields: { rev: { integerValue: String(j.rev) }, ...(j.deleted ? { deleted: { booleanValue: true } } : { json: { stringValue: j.json } }) } },
      updateTransforms: [{ fieldPath: 'synced', setToServerValue: 'REQUEST_TIME' }],
    })) }, await bearer());
    if (!still()) return;
    for (const j of part) {
      if (j.deleted) { if (s.gone[j.id] === j.rev) delete s.gone[j.id]; delete s.base[j.id]; }
      else s.base[j.id] = j.rev;
    }
  }
}

// Download first, then upload, so an old offline device cannot overwrite newer changes.
export async function run(db) {
  const uid = user.uid, still = () => user?.uid === uid && db.sync?.uid === uid;
  const changed = await pull(db, still).catch(explain);
  if (still()) await push(db, still).catch(explain);
  return changed;
}
function explain(err) {
  if (err.code === 401) access = null;
  if (err.code === 403) throw fail('The database refused access. Check that the rules from firestore.rules are published.', 403);
  if (err.code === 404) throw fail('The online database was not found. Check the project ID, and that Firestore is created.', 404);
  if (err.code === 429) throw fail('The free daily limit was reached. Syncing continues tomorrow.', 429);
  throw err;
}
