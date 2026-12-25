// Searches AniList, MangaBaka and Kitsu together and shows each series once.
// MangaBaka records which AniList and Kitsu entries are the same series. That is trusted first.
// Otherwise two results are the same when they share a title in any language, their years agree and their types fit.
import { search as anilist, trending, matchTitles, letters, sameName } from './core.js';

const LIMIT = 20;
export const NAMES = { al: 'AniList', mb: 'MangaBaka', ki: 'Kitsu' };
const PUB = { releasing: 'Ongoing', current: 'Ongoing', completed: 'Finished', finished: 'Finished', hiatus: 'On hiatus', cancelled: 'Cancelled', upcoming: 'Not out yet', unreleased: 'Not out yet', tba: 'Not out yet' };
const KIND = { manga: 'Manga', manhwa: 'Manhwa', manhua: 'Manhua', oel: 'Comic' };
const words = g => g.split(/[_ ]/).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

async function get(url) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`Error ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}

export function fromMangaBaka(s) {
  const t = Array.isArray(s.titles) ? s.titles : [], en = t.filter(x => x.language === 'en');
  const alts = [s.title, s.native_title, s.romanized_title, ...t.map(x => x.title)].filter(Boolean);
  const ids = { mb: `mb${s.id}` };
  if (s.source?.anilist?.id) ids.al = `al${s.source.anilist.id}`;
  if (s.source?.kitsu?.id) ids.ki = `ki${s.source.kitsu.id}`;
  return {
    ids, alts, english: (en.find(x => x.is_primary) || en[0])?.title || '', romaji: s.romanized_title || s.title, native: s.native_title || '',
    cover: s.cover?.x250?.x2 || s.cover?.x250?.x1 || '', kind: KIND[s.type] || 'Comic', pub: PUB[s.status] || '',
    total: s.status === 'completed' ? Math.floor(parseFloat(s.total_chapters)) || 0 : 0, year: +s.year || 0,
    genres: (s.genres || []).map(words), about: (s.description || '').replace(/[*_]/g, ''), url: s.canonical_url || '',
  };
}
async function mangabaka(text, page) {
  const j = await get(`https://api.mangabaka.org/v1/series/search?q=${encodeURIComponent(text)}&limit=${LIMIT}&page=${page}`);
  return { items: (j.data || []).filter(s => s.type in KIND && !s.merged_with && !/erotica|porn/.test(s.content_rating)).map(fromMangaBaka), more: !!j.pagination?.next };
}
async function kitsu(text, page) {
  const j = await get(`https://kitsu.io/api/edge/manga?filter[text]=${encodeURIComponent(text)}&page[limit]=${LIMIT}&page[offset]=${(page - 1) * LIMIT}`);
  return {
    items: (j.data || []).filter(d => d.attributes.subtype in KIND && d.attributes.ageRating !== 'R18').map(({ id, attributes: a }) => ({
      ids: { ki: `ki${id}` }, alts: [a.canonicalTitle, ...Object.values(a.titles || {}), ...(a.abbreviatedTitles || [])].filter(Boolean),
      english: a.titles?.en || a.titles?.en_us || '', romaji: a.canonicalTitle || '', native: a.titles?.ko_kr || a.titles?.ja_jp || a.titles?.zh_cn || '',
      cover: a.posterImage?.medium || '', kind: KIND[a.subtype], pub: PUB[a.status] || '', total: a.chapterCount || 0, year: parseInt(a.startDate, 10) || 0,
      genres: [], about: a.synopsis || '', url: `https://kitsu.app/manga/${a.slug || id}`,
    })), more: !!j.links?.next,
  };
}
const fromAniList = m => ({ ...m, ids: { al: m.id }, alts: [m.english, m.romaji, m.native].filter(Boolean) });

/* ---------- merging ---------- */
const clash = (a, b) => Object.keys(a.ids).some(k => b.ids[k] && b.ids[k] !== a.ids[k]);
function same(a, b) {
  if (Object.keys(a.ids).some(k => a.ids[k] === b.ids[k])) return true;
  if (clash(a, b)) return false; // one site lists them as two different series
  if (a.year && b.year && Math.abs(a.year - b.year) > 1) return false;
  if (a.kind !== b.kind && a.kind !== 'Comic' && b.kind !== 'Comic') return false;
  const names = new Set(a.alts.map(letters).filter(n => n.length > 3 || /[^\x00-\x7f]/.test(n)));
  return b.alts.some(n => names.has(letters(n)));
}
function join(a, b) {
  const out = { ...a, ids: { ...b.ids, ...a.ids }, alts: [...new Set([...a.alts, ...b.alts])] };
  for (const k of ['english', 'romaji', 'native', 'cover', 'pub', 'total', 'year', 'about', 'url']) out[k] ||= b[k];
  if (!out.genres.length) out.genres = b.genres;
  if (out.kind === 'Comic' && b.kind !== 'Comic') out.kind = b.kind;
  return out;
}
// `lists` go in order of trust: the first one wins where details differ. MangaBaka joins early because it links the others.
export function merge(lists) {
  const out = [];
  lists.forEach(list => list.forEach((item, rank) => {
    let cur = { rank, ...item };
    for (let i = 0; i < out.length;) {
      if (!same(out[i], cur)) { i++; continue; }
      const old = out.splice(i, 1)[0];
      cur = { ...join(old, cur), rank: Math.min(old.rank, cur.rank) };
      i = 0; // the joined record knows more ids and names, so compare again
    }
    out.push(cur);
  }));
  return out.map(m => ({ ...m, id: m.ids.al || m.ids.mb || m.ids.ki }));
}
function order(items, text) {
  const q = letters(text), score = m => { const n = m.alts.map(letters); return n.includes(q) ? 0 : n.some(x => x.startsWith(q)) ? 1 : 2; };
  return items.map(m => [score(m), m]).sort((a, b) => a[0] - b[0] || a[1].rank - b[1].rank).map(x => x[1]);
}
export const isExact = (m, text) => sameName(m, text) || !!m.alts?.some(n => letters(n) === letters(text));

/* ---------- search ---------- */
const FITS = { JP: ['Manga'], KR: ['Manhwa', 'Comic'], CN: ['Manhua'] };
export async function search(text, country, page, signal) {
  if (!text) { const r = await trending(country, page, signal); return { ...r, items: r.items.map(fromAniList) }; }
  const [al, mb, ki] = await Promise.allSettled([anilist(text, country, page, signal), mangabaka(text, page), kitsu(text, page)]);
  if (signal?.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
  const ok = [al, mb, ki].filter(r => r.status === 'fulfilled');
  if (!ok.length) throw al.reason;
  const got = r => r.status === 'fulfilled' ? r.value.items : [];
  const items = merge([got(al).map(fromAniList), got(mb), got(ki)]).filter(m => !country || FITS[country].includes(m.kind));
  const failed = [al, mb, ki].map((r, i) => r.status === 'rejected' && Object.values(NAMES)[i]).filter(Boolean);
  return { items: order(items, text), more: ok.some(r => r.value.more), failed };
}
// For import: AniList in groups, then the other sites for anything without an exact name.
export async function match(titles) {
  const lists = (await matchTitles(titles)).map(l => l.map(fromAniList));
  for (let i = 0; i < titles.length; i++) {
    if (lists[i].some(m => isExact(m, titles[i]))) continue;
    const [mb, ki] = await Promise.allSettled([mangabaka(titles[i], 1), kitsu(titles[i], 1)]);
    lists[i] = order(merge([lists[i], mb.value?.items || [], ki.value?.items || []]), titles[i]).slice(0, 5);
  }
  return lists;
}
