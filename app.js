import { STATUSES, load, save, cleanEntries, newEntry, setStatus, setProgress, refresh, parseList, letters, today, stamp, remember } from './core.js';
import * as cloud from './sync.js';
import { search, match, merge, isExact, NAMES } from './sources.js';
import { latest, newCount, isReady, lastCheck, check, newlyReady } from './latest.js';

const $ = s => document.querySelector(s);
const view = $('#view'), sheet = $('#sheet'), body = $('#sheetBody');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const db = load();
// A search result may already be in the list under another site's id, or as a title added by hand.
const inList = m => find(m.id) || (m.ids && db.entries.find(e => Object.values(m.ids).includes(e.id) || (e.id.startsWith('my') && isExact(m, e.english))));
cloud.prepare(db);
remember(db);
const find = id => db.entries.find(e => e.id === id);
const official = m => (db.settings.titles === 'romaji' ? m.romaji || m.english : m.english || m.romaji);
const nameOf = m => m.name || official(m);

const ui = { tab: 'library', status: 'all', kind: '', sort: 'updated', filter: '' };
const found = { text: '', country: '', items: [], page: 0, more: false, busy: false, error: '', loaded: false };
let imp = { text: '', status: 'plan', rows: null, busy: false, note: '' };
let ctl, timer, openMedia;

function commit() {
  stamp(db);
  const ok = store();
  if (ok) syncSoon(1500);
  return ok;
}
function store() {
  try { save(db); return true; }
  catch { toast('This device could not save the change. Free up some storage and try again.'); return false; }
}

/* ---------- online copy ---------- */
const net = { busy: false, again: false, error: '', needSignIn: false, timer: 0 };
function syncSoon(ms) {
  if (!cloud.account()) return;
  clearTimeout(net.timer);
  net.timer = setTimeout(syncNow, ms);
  showSync();
}
async function syncNow() {
  clearTimeout(net.timer);
  if (!cloud.account()) return;
  if (net.busy) { net.again = true; return; }
  if (!navigator.onLine) return showSync();
  Object.assign(net, { busy: true, again: false });
  showSync();
  let changed = false;
  try { changed = await cloud.run(db); net.error = ''; net.needSignIn = false; }
  catch (err) { net.error = err.code === 'offline' ? '' : err.message; net.needSignIn = err.code === 'signin'; changed = true; }
  // Edits made while waiting were already stamped by commit(), so this only records the synced state.
  remember(db);
  store();
  net.busy = false;
  if (changed) showRemote();
  showSync();
  if (net.again) syncSoon(300);
}
// Shows changes from another device without disturbing what is being typed.
function showRemote() {
  if (sheet.open) {
    if (!find(openMedia.id) && openMedia.rev) { sheet.close(); toast('This title was removed on another device'); }
    else if (!sheet.contains(document.activeElement) || !document.activeElement.matches('input,textarea,select')) { const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; }
  }
  if (ui.tab === 'library') { if (document.activeElement?.id === 'filter') drawRows(); else { const y = scrollY; drawLibrary(); scrollTo(0, y); } }
  else if (ui.tab === 'search') drawResults();
}
function syncText() {
  if (!cloud.account()) return 'Saved on this device only';
  const n = cloud.pending(db), wait = n ? `, ${n} ${n === 1 ? 'change' : 'changes'} waiting` : '';
  if (net.needSignIn) return 'Sign in again to sync';
  if (!navigator.onLine) return `Offline${wait}`;
  if (net.busy) return 'Syncing…';
  if (net.error) return `Not syncing${wait}`;
  return n ? `${n} ${n === 1 ? 'change' : 'changes'} waiting` : 'Synced';
}
function showSync() {
  document.querySelectorAll('[data-sync]').forEach(el => el.textContent = syncText());
  const e = $('#syncError');
  if (e) e.textContent = net.error;
}
function toast(msg, undo) {
  const t = $('#toast');
  // A modal sheet covers the page, so the message has to live inside it while it is open.
  (sheet.open ? sheet : document.body).append(t);
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button>Undo</button>' : ''}`;
  if (undo) t.querySelector('button').onclick = () => { undo(); commit(); t.className = ''; draw(); if (sheet.open) drawSheet(); };
  t.className = 'on';
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.className = '', undo ? 6000 : 3500);
}

// An old Undo must never roll back something newer.
const hideToast = () => { $('#toast').className = ''; };

/* ---------- new chapters ---------- */
const limit = () => db.settings.readyAt || 100;
async function checkNew(force) {
  if (!navigator.onLine) { if (force) toast('You need internet to check for new chapters.'); return; }
  let n = 0, error = '';
  try { n = await check(db.entries, { force, onFill: (id, apply) => { const e = find(id); if (e && apply(e)) commit(); } }); }
  catch (err) { error = err.message; }
  if (force && error) toast(error);
  if (!n && !error) return;
  const fresh = newlyReady(db.entries, limit());
  if (ui.tab === 'more' && !sheet.open && !document.activeElement?.matches('input')) drawMore(); else showRemote();
  if (fresh.length) toast(fresh.length === 1 ? `${nameOf(fresh[0])} is ready to read` : `${fresh.length} titles are ready to read`);
  else if (force && !error) toast('Chapters are up to date');
}
const ready = e => isReady(e, limit());
function newText(e) {
  const l = latest(e), n = newCount(e);
  return n ? `${n} new${l.done ? ', series ended' : ''}` : '';
}

/* ---------- pieces ---------- */
const cover = (m, band = '') => `<span class="cover">${m.cover ? `<img src="${esc(m.cover)}" alt="" loading="lazy">` : `<span class="noart">${esc([...nameOf(m)][0])}</span>`}${band}</span>`;
const facts = m => [m.kind, m.year, m.pub].filter(Boolean).map(esc).join(' · ');
const progress = e => { const t = e.total || latest(e)?.n; return `Ch ${e.progress}${t >= e.progress ? `/${t}` : ''}`; };
const chips = (act, items, on) => `<div class="chips">${items.map(([v, l, n]) => `<button class="chip" data-act="${act}" data-v="${v}" aria-pressed="${v === on}">${l}${n == null ? '' : `<span>${n}</span>`}</button>`).join('')}</div>`;
const options = (o, on) => o.map(([v, l]) => `<option value="${v}"${String(v) === String(on) ? ' selected' : ''}>${l}</option>`).join('');

/* ---------- my list ---------- */
const SORTS = {
  updated: (a, b) => b.updated - a.updated, title: (a, b) => nameOf(a).localeCompare(nameOf(b)),
  fresh: (a, b) => newCount(b) - newCount(a) || b.updated - a.updated,
  score: (a, b) => b.score - a.score || b.updated - a.updated, added: (a, b) => b.added - a.added,
};
function drawLibrary() {
  const n = s => s === 'all' ? db.entries.length : s === 'ready' ? db.entries.filter(ready).length : db.entries.filter(e => e.status === s).length;
  view.innerHTML = `<div class="head"><h1>My list</h1><button class="sync" data-act="tab" data-tab="more" data-sync>${esc(syncText())}</button></div>
  ${chips('status', [['all', 'All', n('all')], ['ready', 'Ready', n('ready')], ...Object.entries(STATUSES).map(([k, l]) => [k, l, n(k)])], ui.status)}
  ${db.entries.length ? `<div class="tools"><input class="field" id="filter" type="search" placeholder="Find in my list" aria-label="Find in my list" value="${esc(ui.filter)}">
  <select class="field" id="sort" aria-label="Sort">${options([['updated', 'Last updated'], ['fresh', 'Most new'], ['title', 'Title A–Z'], ['score', 'My score'], ['added', 'Date added']], ui.sort)}</select></div>` : ''}
  <div id="rows"></div>`;
  drawRows();
  const c = view.querySelector('.chip[aria-pressed=true]');
  c.parentNode.scrollLeft = c.offsetLeft - 60;
}
function drawRows() {
  const f = ui.filter.trim().toLowerCase();
  const list = db.entries.filter(e => (ui.status === 'all' || (ui.status === 'ready' ? ready(e) : e.status === ui.status)) && (!f || [e.name, e.english, e.romaji, e.native].some(t => t.toLowerCase().includes(f)))).sort(SORTS[ui.sort]);
  $('#rows').innerHTML = list.length ? `<ul class="list">${list.map(e => `<li class="row">
    <button class="open" data-act="open" data-id="${esc(e.id)}">${cover(e, `<span class="obi">${progress(e)}</span>`)}
      <span class="info"><span class="title">${esc(nameOf(e))}</span><span class="meta">${facts(e)}</span>
      <span class="meta">${ui.status === 'all' ? STATUSES[e.status] : ''}${ui.status === 'all' && e.score ? ' · ' : ''}${e.score ? `★ ${e.score}/10` : ''}</span>${newText(e) ? `<span class="new${ready(e) ? ' on' : ''}">${newText(e)}</span>` : ''}</span></button>
    <span class="side">${e.status === 'read' || e.status === 'dropped' ? '' : `<button class="plus" data-act="plus" data-id="${esc(e.id)}" aria-label="One more chapter of ${esc(nameOf(e))}">+1</button>`}</span></li>`).join('')}</ul>`
    : f ? '<div class="empty soft">Nothing in this list matches that.</div>'
    : ui.status === 'ready' ? `<div class="empty"><h2>Nothing ready yet</h2><p class="soft">A title you are reading shows up here once it has ${limit()} new chapters, or when the series ends.</p></div>`
    : db.entries.length ? `<div class="empty soft">Nothing in ${STATUSES[ui.status]} yet.</div>`
    : `<div class="empty"><h2>Your list is empty</h2><p class="soft">Search for a title to add, or bring in a list you already have.</p><button class="btn main" data-act="tab" data-tab="search">Search titles</button><button class="btn" data-act="import">Import a list</button></div>`;
}

/* ---------- search ---------- */
function drawSearch() {
  view.innerHTML = `<div class="head"><h1>Search</h1></div>
  <input class="field" id="q" type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" placeholder="Manga or manhwa title" aria-label="Manga or manhwa title" value="${esc(found.text)}">
  <div style="height:8px"></div>${chips('country', [['', 'All'], ['JP', 'Manga'], ['KR', 'Manhwa'], ['CN', 'Manhua']], found.country)}<div id="results"></div>`;
  drawResults();
  if (!found.loaded && !found.busy) runSearch();
}
function drawResults() {
  const el = $('#results');
  if (!el) return;
  el.innerHTML = `${found.text.trim() || !found.items.length ? '' : '<h2>Popular right now</h2>'}
  <ul class="list">${found.items.map(m => { const e = inList(m); return `<li class="row"><button class="open" data-act="open" data-id="${esc(m.id)}">${cover(m)}
    <span class="info"><span class="title">${esc(nameOf(m))}</span><span class="meta">${facts(m)}</span><span class="meta">${m.total ? m.total + ' chapters' : esc(m.genres.slice(0, 2).join(', '))}</span></span></button>
    <span class="side">${e ? `<span class="in">${STATUSES[e.status]}</span>` : `<button class="add" data-act="open" data-id="${esc(m.id)}" aria-label="Add ${esc(nameOf(m))}">Add</button>`}</span></li>`; }).join('')}</ul>
  ${found.error ? `<div class="empty"><p>${esc(found.error)}</p><button class="btn" data-act="retry">Try again</button></div>`
    : found.busy ? '<div class="empty soft">Searching…</div>'
    : found.more ? '<div class="empty"><button class="btn" data-act="more">Show more</button></div>'
    : found.items.length ? '' : '<div class="empty soft">No titles found. Try the Japanese or Korean name, or a shorter search.</div>'}
  ${found.failed?.length && !found.busy && !found.error ? `<p class="soft small" style="text-align:center">${esc(found.failed.join(' and '))} did not answer, so some titles may be missing.</p>` : ''}
  ${found.text.trim() && !found.busy ? `<div class="empty"><button class="btn" data-act="manual">Add “${esc(found.text.trim())}” by hand</button></div>` : ''}`;
}
async function runSearch(page = 1) {
  ctl?.abort();
  const me = ctl = new AbortController();
  if (page === 1) found.items = [];
  Object.assign(found, { busy: true, error: '', loaded: true });
  drawResults();
  try {
    const r = await search(found.text.trim(), found.country, page, me.signal);
    if (me !== ctl) return;
    // Later pages can hold the same series from another site, so they are merged too.
    const added = found.items.length ? merge([found.items, r.items]) : r.items;
    const place = new Map([...found.items, ...r.items].map((m, i) => [m.id, i]));
    found.items = added.sort((a, b) => (place.get(a.id) ?? 1e6) - (place.get(b.id) ?? 1e6));
    Object.assign(found, { page, more: r.more, busy: false, failed: r.failed || [] });
  } catch (err) {
    if (me !== ctl) return;
    Object.assign(found, { busy: false, error: err.message });
  }
  drawResults();
}

/* ---------- title sheet ---------- */
function openSheet(media) {
  $('#toast').className = '';
  openMedia = media;
  drawSheet();
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
function drawSheet() {
  const e = find(openMedia.id), m = e || openMedia;
  body.innerHTML = `<div class="top">${cover(m)}<div><h2>${esc(nameOf(m))}</h2>${m.name ? `<p class="small">${esc(official(m))}</p>` : ''}
    <p class="soft small">${facts(m)}${m.total ? ` · ${m.total} chapters` : ''}</p>${m.genres.length ? `<p class="soft small">${esc(m.genres.slice(0, 4).join(', '))}</p>` : ''}</div>
    <button class="close" data-act="close" aria-label="Close">×</button></div>
  <div><h2>${e ? 'In my list' : 'Add to'}</h2><div class="seg">${Object.entries(STATUSES).map(([k, l]) => `<button class="btn" data-act="set" data-v="${k}" aria-pressed="${e?.status === k}">${l}</button>`).join('')}</div></div>
  ${e ? `<label class="lab">Chapters read${e.total ? ` (of ${e.total})` : ''}<span class="step"><button class="btn" data-act="minus" aria-label="One chapter less">−</button><input class="field" id="prog" type="number" inputmode="numeric" min="0" value="${e.progress}"><button class="btn main" data-act="plus" data-id="${esc(e.id)}" aria-label="One chapter more">+</button></span></label>
  ${latest(e) ? `<div class="news"><p><b>Chapter ${latest(e).n} is out.</b> ${newCount(e) ? `${newText(e)}.` : 'You are caught up.'}${latest(e).pause ? ' On hiatus.' : ''}</p>${newCount(e) ? '<button class="btn" data-act="caughtUp">I’m caught up</button>' : ''}<p class="soft small">Count from <a href="${esc(latest(e).url)}" target="_blank" rel="noopener">MangaBaka</a></p></div>` : ''}
  <label class="lab">My score<select class="field" id="score">${options([[0, 'Not scored'], ...Array.from({ length: 10 }, (_, i) => [10 - i, 10 - i])], e.score)}</select></label>
  <div class="two"><label class="lab">Started<input class="field" id="start" type="date" value="${e.start}"></label><label class="lab">Finished<input class="field" id="finish" type="date" value="${e.finish}"></label></div>
  <label class="lab">My name for it<input class="field" id="name" autocomplete="off" placeholder="${esc(official(e))}" value="${esc(e.name)}"></label>
  <label class="lab">Where I read it<input class="field" id="link" type="url" inputmode="url" autocomplete="off" autocapitalize="off" placeholder="Paste a link" value="${esc(e.link)}"></label>
  ${e.link ? `<a class="btn main" href="${esc(e.link)}" target="_blank" rel="noopener">Open ${esc(host(e.link))}</a>` : ''}
  <label class="lab">Notes<textarea class="field" id="notes" rows="4">${esc(e.notes)}</textarea></label>` : ''}
  ${m.ids ? `<p class="soft small">Found on ${esc(Object.keys(NAMES).filter(k => m.ids[k]).map(k => NAMES[k]).join(', '))}</p>` : ''}
  ${m.about ? `<div><h2>About</h2><p class="desc soft">${esc(m.about)}</p></div>` : ''}
  ${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">View on ${esc(host(m.url).startsWith('anilist') ? 'AniList' : host(m.url).startsWith('mangabaka') ? 'MangaBaka' : host(m.url).startsWith('kitsu') ? 'Kitsu' : host(m.url))}</a>` : ''}
  ${e ? '<button class="btn wide bad" data-act="remove">Remove from my list</button>' : ''}`;
}
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'link'; } };
function changeProgress(e, n) {
  const old = { ...e };
  const moved = setProgress(e, n);
  if (commit() && moved) toast(`Moved to ${STATUSES[moved]}`, () => { const cur = find(e.id); if (cur) Object.assign(cur, old); });
}

/* ---------- more ---------- */
function drawMore() {
  const last = db.settings.lastBackup;
  view.innerHTML = `<div class="head"><h1>More</h1></div>
  <section class="panel"><h2>Online copy</h2>${!cloud.configured ? '<p class="soft">Not set up yet. Your list is saved on this device only. The steps are in the project’s README.</p>'
    : cloud.account() && !net.needSignIn ? `<p>${esc(cloud.account().email)}</p><p class="soft" data-sync>${esc(syncText())}</p><p class="err" id="syncError" role="status">${esc(net.error)}</p>
      <button class="btn" data-act="syncNow">Sync now</button><button class="btn" data-act="signOut">Sign out</button>`
    : `<p class="soft">Sign in with the same account on your iPhone and Mac to keep one list. You can still read and edit it offline.</p>
      <form id="login"><label class="lab">Email<input class="field" id="email" type="email" autocomplete="username" autocapitalize="off" required value="${esc(cloud.account()?.email)}"></label>
      <label class="lab">Password<input class="field" id="password" type="password" autocomplete="current-password" required></label>
      <p class="err" id="loginError" role="alert"></p><button class="btn main">Sign in</button><button class="btn" type="button" data-act="forgot">Email me a password reset</button></form>`}</section>
  <section class="panel"><h2>New chapters</h2><p class="soft">Titles you are reading move to Ready once enough new chapters are out, or when the series ends. The app checks once a day when you open it.</p>
  <label class="lab">Tell me after<select class="field" id="readyAt">${options([25, 50, 75, 100, 150, 200].map(n => [n, `${n} new chapters`]), limit())}</select></label>
  <p class="small">Last check: ${lastCheck(db.entries) ? esc(new Date(lastCheck(db.entries)).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })) : 'never'}</p><button class="btn" data-act="checkNew">Check now</button></section>
  <section class="panel"><h2>Import a list</h2><p class="soft">Paste titles from anywhere and the app finds each one.</p><button class="btn main" data-act="import">Import titles</button></section>
  <section class="panel"><h2>Backup</h2><p class="soft">${cloud.account() ? 'Your list is kept online and on this device. A backup file is an extra copy you hold yourself.' : 'Your list is stored only on this device. Clearing the browser or deleting the app from the Home Screen deletes it, so save a backup now and then.'}</p>
  <p class="small">Last backup: ${last ? esc(last) : 'never'}</p><button class="btn" data-act="backup" ${db.entries.length ? '' : 'disabled'}>Save a backup</button><button class="btn" data-act="restore">Restore from a backup</button></section>
  <section class="panel"><h2>Titles</h2><label class="lab">Show titles in<select class="field" id="titles">${options([['english', 'English'], ['romaji', 'Original (romanized)']], db.settings.titles)}</select></label>
  <button class="btn" data-act="refresh" ${db.entries.length ? '' : 'disabled'}>Update chapter counts and covers</button></section>
  <p class="soft small" style="margin-top:18px">Titles and covers come from <a href="https://anilist.co" target="_blank" rel="noopener">AniList</a>, <a href="https://mangabaka.org" target="_blank" rel="noopener">MangaBaka</a> (CC BY-NC-SA 4.0) and <a href="https://kitsu.app" target="_blank" rel="noopener">Kitsu</a>. Newest chapter counts come from MangaBaka.</p>`;
}
async function backup() {
  const file = new File([JSON.stringify({ app: 'manga-list', version: 1, entries: db.entries, settings: db.settings }, null, 1)], `manga-list-${today()}.json`, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else {
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  } catch (err) {
    if (err.name !== 'AbortError') toast('The backup could not be saved. Try again.');
    return;
  }
  db.settings.lastBackup = today();
  commit(); draw();
}
async function restore(file) {
  let list = [];
  try { list = cleanEntries(JSON.parse(await file.text()).entries); } catch { /* handled below */ }
  if (!list.length) return toast('That file is not a Manga List backup.');
  const old = db.entries;
  // Keep whichever copy of each title was changed most recently.
  const all = new Map(old.map(e => [e.id, e]));
  for (const e of list) if (!all.has(e.id) || e.updated > all.get(e.id).updated) all.set(e.id, e);
  db.entries = [...all.values()];
  if (!commit()) { db.entries = old; return; }
  ui.tab = 'library'; draw();
  // Undo only what the restore touched, so changes synced in the meantime stay.
  const before = new Map(old.map(e => [e.id, e])), touched = new Set(list.filter(e => before.get(e.id) !== find(e.id)).map(e => e.id));
  toast(`Restored ${list.length} titles`, () => db.entries = [...db.entries.filter(e => !touched.has(e.id)), ...old.filter(e => touched.has(e.id))]);
}
async function refreshAll(btn) {
  btn.disabled = true; btn.textContent = 'Updating…';
  const ids = db.entries.filter(e => /^al\d+$/.test(e.id)).map(e => +e.id.slice(2));
  try {
    for (let i = 0; i < ids.length; i += 50) {
      for (const m of await refresh(ids.slice(i, i + 50))) { const e = find(m.id); if (e) Object.assign(e, m); }
      commit(); // before any wait, so syncing sees these changes
      if (i + 50 < ids.length) await sleep(2200);
    }
    toast('Titles updated');
  } catch (err) { toast(err.message); }
  if (ui.tab === 'more') draw();
}

/* ---------- import ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
function drawImport() {
  if (!imp.rows) {
    view.innerHTML = `<div class="head"><h1>Import</h1><button class="btn" data-act="tab" data-tab="more">Cancel</button></div>
    <p class="soft">One title per line. You can add a chapter, like “Solo Leveling - ch 45”, and headings such as “Reading” or “Dropped” to sort them.</p>
    <div class="panel"><label class="lab">Titles<textarea class="field" id="impText" rows="9" autocorrect="off" placeholder="Reading&#10;One Piece - ch 1100&#10;Omniscient Reader&#10;&#10;Dropped&#10;Tower of God">${esc(imp.text)}</textarea></label>
    <button class="btn" data-act="pickList">Open a text or CSV file</button>
    <label class="lab">Titles without a heading go to<select class="field" id="impStatus">${options(Object.entries(STATUSES), imp.status)}</select></label>
    <button class="btn main" data-act="match">Find titles</button></div>`;
    return;
  }
  const n = imp.rows.filter(r => r.use).length;
  view.innerHTML = `<div class="head"><h1>Check matches</h1><button class="btn" data-act="impBack">Back</button></div>
  <p class="soft" style="margin-bottom:12px" role="status">${esc(imp.note)}</p>
  <div class="list">${imp.rows.map((r, i) => {
    const m = r.options[r.pick], have = m && inList(m);
    return `<div class="match"><input type="checkbox" data-row="${i}" aria-label="Import ${esc(r.title)}" ${r.use ? 'checked' : ''} ${have || !r.done ? 'disabled' : ''}>
    ${m ? cover(m) : '<span class="cover"></span>'}<div><p class="small soft">${esc(r.title)} · ${STATUSES[r.status]}${r.progress ? ` · Ch ${r.progress}` : ''}</p>
    ${!r.done ? '<p>Waiting…</p>' : have ? `<p><b>${esc(nameOf(m))}</b> is already in your list</p>`
      : `<select class="field" data-pick="${i}" aria-label="Match for ${esc(r.title)}">${options([...r.options.map((o, k) => [k, esc(`${nameOf(o)} (${[o.kind, o.year].filter(Boolean).join(', ')})`)]), [-1, 'Not listed: add title only']], r.pick)}</select>`}</div></div>`; }).join('')}</div>
  <div class="empty"><button class="btn main wide" data-act="impAdd" ${imp.busy || !n ? 'disabled' : ''}>Add ${n} ${n === 1 ? 'title' : 'titles'}</button></div>`;
}
async function runMatch() {
  const parsed = parseList(imp.text, imp.status);
  if (!parsed.length) return toast('Type or paste at least one title first.');
  const job = imp;
  Object.assign(imp, { busy: true, rows: parsed.map(p => ({ ...p, options: [], pick: -1, use: false, done: false })) });
  const show = () => { if (imp === job && ui.tab === 'import') { const y = scrollY; drawImport(); scrollTo(0, y); } };
  const SIZE = 5;
  for (let i = 0; i < job.rows.length && imp === job;) {
    const part = job.rows.slice(i, i + SIZE);
    job.note = `Finding titles, ${i} of ${job.rows.length} done. Keep the app open.`;
    show();
    try {
      const res = await match(part.map(r => r.title));
      part.forEach((r, k) => { r.options = res[k]; r.pick = res[k].length ? 0 : -1; r.done = true; r.use = !(r.options[0] && inList(r.options[0])); });
      i += SIZE;
      if (i < job.rows.length) await sleep(2200); // stays under AniList's 30 requests a minute
    } catch (err) {
      if (err.wait) { job.note = 'AniList asked us to slow down. Continuing in about a minute.'; show(); await sleep(err.wait); continue; }
      job.rows.slice(i).forEach(r => { r.done = true; r.use = false; });
      job.failed = err.message;
      break;
    }
  }
  if (imp !== job) return;
  job.busy = false;
  job.note = job.failed ? `${job.failed} Titles that were not looked up are unticked.` : 'Untick anything you do not want, or pick a different match.';
  show();
}
const manual = title => ({ id: 'my' + crypto.randomUUID(), english: title, romaji: '', native: '', cover: '', kind: 'Added by hand', pub: '', total: 0, year: 0, genres: [], about: '', url: '' });
function addImported() {
  const old = [...db.entries], added = new Set();
  let n = 0;
  for (const r of imp.rows) {
    if (!r.use) continue;
    const m = r.options[r.pick] || manual(r.title);
    if (inList(m)) continue;
    const e = newEntry(m, r.status, r.progress);
    if (![e.english, e.romaji].some(n => letters(n) === letters(r.title))) e.name = r.title; // keep the name you know it by
    e.start = e.finish = ''; // imported titles were not started or finished today
    db.entries.push(e); added.add(e.id); n++;
  }
  if (!commit()) { db.entries = old; return; }
  imp = { text: '', status: 'plan', rows: null, busy: false, note: '' };
  Object.assign(ui, { tab: 'library', status: 'all' }); draw();
  toast(`Added ${n} ${n === 1 ? 'title' : 'titles'}`, () => db.entries = db.entries.filter(e => !added.has(e.id)));
}

/* ---------- events ---------- */
function draw() {
  ({ library: drawLibrary, search: drawSearch, more: drawMore, import: drawImport })[ui.tab]();
  document.querySelectorAll('.tabs button').forEach(b => {
    if (b.dataset.tab === (ui.tab === 'import' ? 'more' : ui.tab)) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}
const actions = {
  tab(b) { ui.tab = b.dataset.tab; draw(); scrollTo(0, 0); },
  status(b) { ui.status = b.dataset.v; draw(); },
  country(b) { found.country = b.dataset.v; found.loaded = false; found.items = []; found.busy = false; drawSearch(); },
  open(b) { const m = find(b.dataset.id) || found.items.find(i => i.id === b.dataset.id); if (m) openSheet(inList(m) || m); },
  plus(b) { const e = find(b.dataset.id); changeProgress(e, e.progress + 1); refreshViews(); },
  caughtUp() { const e = find(openMedia.id); changeProgress(e, latest(e).n); refreshViews(); },
  checkNew(b) { b.disabled = true; b.textContent = 'Checking…'; checkNew(true).then(() => { if (ui.tab === 'more') drawMore(); }); },
  minus() { const e = find(openMedia.id); changeProgress(e, Math.max(0, e.progress - 1)); refreshViews(); },
  set(b) {
    const e = find(openMedia.id), s = b.dataset.v;
    if (e) setStatus(e, s); else db.entries.push(newEntry(openMedia, s));
    if (commit() && !e) toast(`Added to ${STATUSES[s]}`);
    refreshViews();
  },
  remove() {
    const e = find(openMedia.id);
    db.entries = db.entries.filter(x => x !== e);
    commit(); sheet.close();
    toast(`Removed ${nameOf(e)}`, () => db.entries.push(e));
  },
  close() { sheet.close(); },
  retry() { runSearch(found.items.length ? found.page + 1 : 1); },
  more() { runSearch(found.page + 1); },
  manual() { openSheet(manual(found.text.trim())); },
  import() { ui.tab = 'import'; draw(); scrollTo(0, 0); },
  pickList() { $('#listFile').click(); },
  match() { runMatch(); },
  impBack() { imp = { ...imp, rows: null, busy: false, failed: '' }; draw(); },
  impAdd() { addImported(); },
  backup() { backup(); },
  restore() { $('#restoreFile').click(); },
  refresh(b) { refreshAll(b); },
  syncNow() { syncNow(); },
  signOut() {
    const n = cloud.pending(db);
    if (n) { syncNow(); return toast(navigator.onLine ? 'Still uploading. Try again in a moment.' : 'Some changes are not online yet. Connect to the internet before signing out.'); }
    cloud.signOut(); draw(); toast('Signed out. The list stays on this device.');
  },
  async forgot() {
    const el = $('#email');
    if (!el.reportValidity()) return;
    try { await cloud.resetPassword(el.value.trim()); toast('If that account exists, a reset email is on its way.'); }
    catch { toast('The reset email could not be sent. Try again later.'); }
  },
};
function refreshViews() {
  if (sheet.open) { const y = sheet.scrollTop; drawSheet(); sheet.scrollTop = y; }
  if (ui.tab === 'library') { const y = scrollY; drawLibrary(); scrollTo(0, y); } else if (ui.tab === 'search') drawResults();
}
document.addEventListener('click', ev => {
  if (ev.target === sheet) return sheet.close();
  const b = ev.target.closest('[data-act]');
  if (b) { hideToast(); if (b.closest('label')) ev.preventDefault(); actions[b.dataset.act](b); }
});
document.addEventListener('input', ev => {
  hideToast();
  const t = ev.target;
  if (t.id === 'filter') { ui.filter = t.value; drawRows(); }
  if (t.id === 'q') { found.text = t.value; clearTimeout(timer); timer = setTimeout(runSearch, 600); }
  if (t.id === 'impText') imp.text = t.value;
  if (t.id === 'notes') { const e = find(openMedia.id); e.notes = t.value; e.updated = Date.now(); commit(); }
});
document.addEventListener('change', async ev => {
  const t = ev.target, e = openMedia && find(openMedia.id);
  if (t.id === 'sort') { ui.sort = t.value; drawRows(); }
  else if (t.id === 'titles') { db.settings.titles = t.value; commit(); }
  else if (t.id === 'impStatus') imp.status = t.value;
  else if (t.id === 'prog') { changeProgress(e, t.value); refreshViews(); }
  else if (t.id === 'name') { e.name = t.value.trim(); e.updated = Date.now(); commit(); refreshViews(); }
  else if (t.id === 'link') {
    const v = t.value.trim(), u = !v || /^https:\/\//i.test(v) ? v : `https://${v.replace(/^http:\/\//i, '')}`;
    if (u && !URL.canParse(u)) return toast('That does not look like a link.');
    e.link = u; e.updated = Date.now(); commit(); refreshViews();
  }
  else if (t.id === 'readyAt') { db.settings.readyAt = +t.value; store(); newlyReady(db.entries, limit()); }
  else if (t.id === 'score') { e.score = +t.value; e.updated = Date.now(); commit(); }
  else if (t.id === 'start' || t.id === 'finish') { e[t.id] = t.value; e.updated = Date.now(); commit(); }
  else if (t.dataset.row) { imp.rows[t.dataset.row].use = t.checked; drawImportKeep(); }
  else if (t.dataset.pick) { const r = imp.rows[t.dataset.pick]; r.pick = +t.value; r.use = !(r.options[r.pick] && inList(r.options[r.pick])); drawImportKeep(); }
  else if (t.type === 'file' && t.files[0]) {
    const f = t.files[0];
    if (t.id === 'restoreFile') await restore(f); else { imp.text = await f.text(); draw(); }
    t.value = '';
  }
});
document.addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = ev.target.querySelector('.main');
  btn.disabled = true; btn.textContent = 'Signing in…';
  try {
    await cloud.signIn($('#email').value.trim(), $('#password').value);
    cloud.prepare(db); store();
    Object.assign(net, { needSignIn: false, error: '' });
    draw(); syncNow();
  } catch (err) { btn.disabled = false; btn.textContent = 'Sign in'; $('#loginError').textContent = err.message; }
});
const drawImportKeep = () => { const y = scrollY; drawImport(); scrollTo(0, y); };
document.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.id === 'q') { clearTimeout(timer); ev.target.blur(); runSearch(); } });
sheet.addEventListener('close', () => { if ($('#toast').className) document.body.append($('#toast')); draw(); });
view.addEventListener('error', ev => { if (ev.target.tagName === 'IMG') ev.target.remove(); }, true);

// Keep up with the other device: on open, on return, when internet comes back, and each minute while visible.
addEventListener('online', syncNow);
addEventListener('offline', showSync);
document.addEventListener('visibilitychange', () => { syncNow(); if (document.visibilityState === 'visible') checkNew(); });
setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60000);
// Another tab in this browser saved the list: take its copy instead of overwriting it.
addEventListener('storage', ev => {
  if (ev.key !== 'manga-list:v1' || !ev.newValue) return;
  delete db.sync;
  Object.assign(db, load());
  remember(db);
  showRemote(); showSync();
});

draw();
syncNow().then(() => checkNew()); // after syncing, so it checks the current list
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
