// Newest chapter of each title you are reading, from MangaBaka (AniList has no count for ongoing series).
// Kept outside the synced list: each device looks this up itself, so a check can never overwrite your edits.
import { letters } from './core.js';
import { fromMangaBaka } from './sources.js';

const KEY = 'manga-list:latest', API = 'https://api.mangabaka.org/v1/', DAY = 20 * 3600e3;
let info = {};
try { info = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* looked up again */ }
const store = () => { try { localStorage.setItem(KEY, JSON.stringify(info)); } catch { /* only a cache */ } };

export const latest = e => e.status === 'reading' && info[e.id]?.n ? info[e.id] : null;
export const newCount = e => { const l = latest(e); return l ? Math.max(0, l.n - e.progress) : 0; };
// Ready = enough new chapters, or the series has ended and there is something left to read.
export const isReady = (e, limit) => { const n = newCount(e); return n >= limit || (n > 0 && latest(e).done); };
export const lastCheck = entries => Math.max(0, ...entries.map(e => info[e.id]?.at || 0));

async function get(path) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(API + path, { signal: ctl.signal });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(r.status === 429 ? 'MangaBaka asked us to slow down. Try again later.' : 'MangaBaka is having trouble right now. Try again later.');
    return (await r.json()).data;
  } catch (err) {
    throw err.message.startsWith('MangaBaka') ? err : new Error('Could not reach MangaBaka. Try again later.');
  } finally { clearTimeout(timer); }
}
async function find(e) {
  const known = info[e.id]?.mb;
  if (known) { const s = await get(`series/${known}`); if (s && !s.merged_with) return s; }
  if (e.id.startsWith('mb')) return get(`series/${e.id.slice(2)}`);
  const site = { al: 'anilist', ki: 'kitsu' }[e.id.slice(0, 2)];
  if (site) return (await get(`source/${site}/${e.id.slice(2)}`))?.series?.find(s => s.type !== 'novel');
  const names = [e.english, e.name].filter(Boolean).map(letters);
  const hits = await get(`series/search?q=${encodeURIComponent(e.english || e.name)}&limit=10`);
  return hits?.find(s => s.type !== 'novel' && [s.title, s.native_title, s.romanized_title].some(t => t && names.includes(letters(t))));
}
// Gives a title added by hand its cover and details. Returns true when something was filled in.
function fill(e, s) {
  if (!e.id.startsWith('my') || e.cover) return false;
  const { ids, alts, english, ...m } = fromMangaBaka(s);
  Object.assign(e, m, { about: e.about || m.about });
  return !!e.cover;
}

let running = false;
// Looks up titles not checked in the last day, or all of them with `force`.
export async function check(entries, { force = false, onFill } = {}) {
  if (running) return 0;
  running = true;
  let done = 0;
  try {
    for (const e of entries.filter(e => e.status === 'reading' && (force || Date.now() - (info[e.id]?.at || 0) > DAY))) {
      const s = await find(e);
      info[e.id] = s ? { n: Math.floor(parseFloat(s.total_chapters)) || 0, at: Date.now(), mb: s.id, done: s.status === 'completed', pause: s.status === 'hiatus', url: s.canonical_url } : { n: 0, at: Date.now() };
      if (s && onFill) onFill(e.id, target => fill(target, s));
      done++;
      await new Promise(r => setTimeout(r, 350)); // easy on a free service
    }
  } finally { running = false; store(); }
  return done;
}
// Titles that became ready since the last time this was asked.
export function newlyReady(entries, limit) {
  const now = entries.filter(e => isReady(e, limit)), fresh = now.filter(e => !info[e.id].told);
  for (const [id, i] of Object.entries(info)) i.told = now.some(e => e.id === id);
  store();
  return fresh;
}
