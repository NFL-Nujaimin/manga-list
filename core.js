// Data rules with no screen code: list storage, AniList lookups, import parsing.
export const STATUSES = { reading: 'Reading', read: 'Read', plan: 'Plan to Read', dropped: 'Dropped' };
const KEY = 'manga-list:v1';
const API = 'https://graphql.anilist.co';

export const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD, local time

/* ---------- storage ---------- */
export function load() {
  const empty = { entries: [], settings: { titles: 'english' } };
  const raw = localStorage.getItem(KEY);
  if (!raw) return empty;
  try {
    const d = JSON.parse(raw);
    return { entries: cleanEntries(d.entries), settings: { ...empty.settings, ...d.settings }, ...(d.sync?.uid && { sync: d.sync }) };
  } catch {
    localStorage.setItem(KEY + ':damaged', raw); // never overwrite data we could not read
    return empty;
  }
}
export const save = db => localStorage.setItem(KEY, JSON.stringify(db));

// Marks what changed since the last save with a new `rev`, so syncing knows what to upload.
let snap = new Map();
const plain = e => JSON.stringify({ ...e, rev: 0 });
export function remember(db) { snap = new Map(db.entries.map(e => [e.id, plain(e)])); }
export function stamp(db) {
  const next = new Map();
  for (const e of db.entries) {
    const now = plain(e);
    if (snap.get(e.id) !== now) e.rev = Math.max(Date.now(), (e.rev || 0) + 1, (db.sync?.gone[e.id] || 0) + 1);
    if (db.sync) delete db.sync.gone[e.id];
    next.set(e.id, now);
  }
  if (db.sync) for (const id of snap.keys()) if (!next.has(id)) db.sync.gone[id] = Math.max(Date.now(), (db.sync.base[id] || 0) + 1);
  snap = next;
}

const str = (v, max = 5000) => typeof v === 'string' ? v.slice(0, max) : '';
const num = v => Number.isFinite(+v) && +v > 0 ? Math.floor(+v) : 0;
const date = v => /^\d{4}-\d\d-\d\d$/.test(v) ? v : '';
const https = v => /^https:\/\//.test(v) ? v : '';

// Backups can be edited or damaged, so every field is checked on the way in.
export function cleanEntries(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.filter(e => e && typeof e === 'object' && /^(?!__)[\w-]{1,80}$/.test(e.id) && (e.english || e.romaji)).map(e => ({
    id: String(e.id), english: str(e.english, 400), romaji: str(e.romaji, 400), name: str(e.name, 400), native: str(e.native, 400),
    cover: https(str(e.cover)), kind: str(e.kind, 20) || 'Manga', pub: str(e.pub, 30), total: num(e.total), year: num(e.year),
    genres: Array.isArray(e.genres) ? e.genres.map(g => str(g, 40)).filter(Boolean) : [],
    about: str(e.about), url: https(str(e.url)), link: https(str(e.link, 1000)),
    status: Object.hasOwn(STATUSES, e.status) ? e.status : 'plan', progress: num(e.progress), score: Math.min(10, num(e.score)),
    notes: str(e.notes, 20000), start: date(e.start), finish: date(e.finish), added: num(e.added), updated: num(e.updated), rev: num(e.rev) || num(e.updated) || 1,
  })).filter(e => !seen.has(e.id) && seen.add(e.id));
}

/* ---------- list rules ---------- */
export function newEntry({ ids, alts, rank, ...media }, status, progress = 0) {
  const now = Date.now();
  const e = { name: '', link: '', ...media, status: 'plan', progress, score: 0, notes: '', start: '', finish: '', added: now, updated: now };
  if (status !== 'plan') setStatus(e, status);
  return e;
}
export function setStatus(e, status) {
  e.status = status;
  if (status === 'reading' && !e.start) e.start = today();
  if (status === 'read') {
    if (e.total) e.progress = Math.max(e.progress, e.total);
    if (!e.finish) e.finish = today();
  } else e.finish = '';
  e.updated = Date.now();
}
// Returns the new status when the change moved the title to another list.
export function setProgress(e, n) {
  const before = e.status, up = n > e.progress;
  e.progress = num(n);
  e.updated = Date.now();
  if (up && e.total && e.progress >= e.total && e.pub === 'Finished') setStatus(e, 'read');
  else if (up && e.status === 'plan') setStatus(e, 'reading');
  return e.status !== before ? e.status : null;
}

/* ---------- AniList ---------- */
const FIELDS = 'id title{romaji english native} coverImage{large} countryOfOrigin format status chapters startDate{year} genres description(asHtml:false) siteUrl';
const KIND = { JP: 'Manga', KR: 'Manhwa', CN: 'Manhua', TW: 'Manhua' };
const PUB = { FINISHED: 'Finished', RELEASING: 'Ongoing', NOT_YET_RELEASED: 'Not out yet', CANCELLED: 'Cancelled', HIATUS: 'On hiatus' };

function fromAniList(m) {
  const box = document.createElement('textarea');
  box.innerHTML = (m.description || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '');
  return {
    id: 'al' + m.id, english: m.title.english || '', romaji: m.title.romaji || m.title.native || '', native: m.title.native || '',
    cover: https(m.coverImage?.large), kind: KIND[m.countryOfOrigin] || 'Comic', pub: PUB[m.status] || '', total: m.chapters || 0,
    year: m.startDate?.year || 0, genres: m.genres || [], about: box.value.replace(/\n{3,}/g, '\n\n').trim(), url: https(m.siteUrl),
  };
}
async function ask(query, variables, signal) {
  let r;
  try {
    r = await fetch(API, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ query, variables }) });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error(navigator.onLine ? 'Could not reach AniList. Try again in a minute.' : 'You are offline. Your list still works, but search needs internet.');
  }
  if (r.status === 429) {
    const err = new Error('Too many searches in a short time. Wait a minute, then try again.');
    err.wait = (+r.headers.get('Retry-After') || 60) * 1000;
    throw err;
  }
  const body = await r.json().catch(() => null);
  if (!r.ok || !body?.data) throw new Error('AniList is having trouble right now. Try again later.');
  return body.data;
}
const args = country => `type:MANGA,format_not_in:[NOVEL],isAdult:false${country ? `,countryOfOrigin:${country}` : ''}`;

const page20 = (sort, filter) => `Page(page:$p,perPage:20){pageInfo{hasNextPage} media(${sort},${args(['JP', 'KR', 'CN'].includes(filter) ? filter : '')}){${FIELDS}}}`;
const results = ({ Page }) => ({ items: Page.media.map(fromAniList), more: Page.pageInfo.hasNextPage });
export const search = async (text, country, page, signal) => results(await ask(`query($s:String,$p:Int){${page20('search:$s,sort:SEARCH_MATCH', country)}}`, { s: text, p: page }, signal));
export const trending = async (country, page, signal) => results(await ask(`query($p:Int){${page20('sort:TRENDING_DESC', country)}}`, { p: page }, signal));
export const letters = t => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export const sameName = (m, t) => [m.english, m.romaji, m.native].some(n => letters(n) === letters(t));
// Several titles per request, because AniList limits requests per minute.
export async function matchTitles(titles) {
  const q = `query(${titles.map((_, i) => `$s${i}:String`)}){${titles.map((_, i) => `r${i}:Page(perPage:4){media(search:$s${i},sort:SEARCH_MATCH,${args()}){${FIELDS}}}`).join(' ')}}`;
  const data = await ask(q, Object.fromEntries(titles.map((t, i) => ['s' + i, t])));
  // An exact name beats AniList's order, which can put spin-offs first.
  return titles.map((t, i) => {
    const exact = m => sameName(m, t);
    return data['r' + i].media.map(fromAniList).sort((a, b) => exact(b) - exact(a));
  });
}
export async function refresh(ids) {
  const { Page } = await ask(`query($i:[Int]){Page(perPage:50){media(id_in:$i,type:MANGA){${FIELDS}}}}`, { i: ids });
  return Page.media.map(fromAniList);
}

/* ---------- import ---------- */
const HEADINGS = [
  [/^(currently )?reading$/i, 'reading'], [/^((finished|completed?|done)( (read|reading))?|read)$/i, 'read'],
  [/^(plan(ned)?( to read)?|to read|want to read|ptr|wishlist)$/i, 'plan'], [/^dropped$/i, 'dropped'],
];
const asStatus = t => HEADINGS.find(([re]) => re.test(t.trim()))?.[1];

// One title per line. Understands list headings, bullets, and "Title - ch 45" or "Title, 45/120".
export function parseList(text, fallback) {
  let status = fallback;
  const out = [], seen = new Set();
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/^\uFEFF/, '').replace(/^\s*(?:[-*•▪]|\d+[.)])\s+/, '').replace(/^#+\s*/, '').trim();
    if (!line) continue;
    const head = asStatus(line.replace(/\s*[(\[]?\d*[)\]]?\s*:?\s*$/, ''));
    if (head) { status = head; continue; }
    if (!out.length && /^my\b.*\blist$/i.test(line)) continue; // a heading for the whole list
    let own = status, progress = 0;
    const cells = line.match(/^"((?:[^"]|"")*)"\s*(?:,(.*))?$/);
    let rest = cells ? cells[2] || '' : line, title = cells ? cells[1].replace(/""/g, '"') : '';
    // trailing ", Reading" style status
    const tail = rest.match(/(?:^|[,\t|;]|\s[-–—]\s)\s*([A-Za-z ]+)\s*$/);
    if (tail && asStatus(tail[1])) { own = asStatus(tail[1]); rest = rest.slice(0, tail.index); }
    const ch = rest.match(/[\s,\t|;:(\[–—-]*\b(?:ch(?:ap(?:ter)?)?s?\.?|ep(?:isode)?\.?)\s*(\d+)(?:\.\d+)?(?:\s*\/\s*[\d?]+)?\s*[)\]]?\s*$/i)
      || rest.match(/(?:^|[,\t|;]|\s[-–—]\s|\s(?=\d+\s*\/))\s*(\d+)(?:\s*\/\s*[\d?]+)?\s*$/);
    if (ch) { progress = +ch[1]; rest = rest.slice(0, ch.index); }
    title = (title || rest).trim();
    if (!title || /^"?(title|name)"?(\s*[,\t].*)?$/i.test(title)) continue;
    const key = title.toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push({ title, status: own, progress }); }
  }
  return out;
}
