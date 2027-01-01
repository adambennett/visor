// Visor's page: the open tab's document, with the outline, the status bar, links, live reload, and the window's own
// title bar. Plain TypeScript on the Tauri global (app.withGlobalTauri), no framework. The tabs' model and strip are in
// tabs.ts; the keys and buttons are wired in wire.ts.
import { appWindow, type Doc, invoke } from './bridge.js';
import { $, inDoc, svg, toast } from './dom.js';
import { diskChanged, editing, editingTab, finishEdit, saveEdits } from './edit.js';
import { enhance, frontMatterCard, markMissingImages } from './enhance.js';
import { syncFiles, syncFilesSoon } from './files.js';
import { closeFind, refreshFind, syncHitTicks } from './find.js';
import { baseName, esc, minutes, samePath } from './format.js';
import { hidePeek } from './peek.js';
import { applyPrefs, onSystemTheme, prefs } from './prefs.js';
import { clearMarks, drawReview, sectionKinds, shownText, syncTicks, updateBarTimes } from './review.js';
import { renderStart } from './start.js';
import { flushStore, readStore, writeStore } from './store.js';
import {
  type Anchor, closed, findTab, loadSession, newTab, pinnedCount, renderTabs, saveSession, setPinned, state,
  syncWatch, type Tab, tabs,
} from './tabs.js';
import { adoptTitles, wireTooltips } from './tooltip.js';
import { wire } from './wire.js';

export const app = $('app');
export const docEl = $('doc');
export const scroller = $('scroller');
const outlineEl = $('outline');

let heads: HTMLElement[] = [];
/** The file on the page. */
export const current = (): Doc | null => state.shown?.doc ?? null;

export function topOf(el: Element): number {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

// ---- Drawing the open tab's file
/** The outline again, from the headings on the page now (after an edit is saved). */
export function refreshOutline() {
  buildOutline();
  onScroll();
}

function buildOutline() {
  heads = Array.from(docEl.querySelectorAll<HTMLElement>('h1, h2, h3'));
  // A dot on each section that holds a review mark.
  const kinds = sectionKinds(heads);
  const dot = { new: 'New since you last read it', chg: 'Changed since you last read it', del: 'Something was removed here' };
  outlineEl.innerHTML = heads.length
    ? heads
        .map((h, i) => {
          const k = kinds[i];
          const mark = k ? `<span class="cdot ${k}" data-tip="${dot[k]}"></span>` : '';
          return `<div class="ol-item l${h.tagName[1]}" data-i="${i}"><span class="ol-t">${esc(shownText(h).trim())}</span>${mark}</div>`;
        })
        .join('')
    : '<div class="empty">No headings</div>';
  filterOutline();
}

/** The Outline's heading `i` on the page (for its right-click menu). */
export const headingAt = (i: number): HTMLElement | null => heads[i] ?? null;

export function filterOutline() {
  const q = ($('ol-filter') as HTMLInputElement).value.trim().toLowerCase();
  outlineEl.querySelectorAll<HTMLElement>('.ol-item').forEach((item) => {
    item.classList.toggle('hide', !!q && !(item.textContent || '').toLowerCase().includes(q));
  });
}

export function scrollToHeading(i: number) {
  if (heads[i]) scroller.scrollTo({ top: topOf(heads[i]) - 14, behavior: 'smooth' });
}

function crumbs(d: Doc) {
  const parts = d.folders.map((f) => `<span>${esc(f)}</span><span class="sep">›</span>`).join('');
  const c = $('crumbs');
  c.innerHTML = `${svg('i-folder')}${parts}<b>${esc(d.name)}</b>`;
  c.dataset.tip = `${d.path}\nClick to show it in Explorer`;
}

export function anchorNow(): Anchor {
  const top = scroller.scrollTop;
  let at: HTMLElement | null = null;
  for (const h of heads) {
    if (topOf(h) <= top + 4) at = h;
    else break;
  }
  return { id: at?.id || null, offset: at ? top - topOf(at) : 0, top };
}

/** Puts the reader back at a place: a heading and the distance below it, or a plain scroll offset. */
export function restore(place: Anchor | number) {
  if (typeof place === 'number') {
    scroller.scrollTop = place;
    return;
  }
  const h = place.id ? inDoc(place.id) : null;
  scroller.scrollTop = h ? topOf(h) + place.offset : place.top;
}

let shows = 0;
let lastPath = '';
/** Puts a tab's file on the page at a place. */
/** Draws a file on the page. `bars`: it is about to be edited, so its review marks are drawn as bars only (review.ts). */
export function show(t: Tab, d: Doc, place: Anchor | number, bars = false) {
  // Never over the page being edited (it is the only copy of what is not saved yet): editing ends first, always.
  if (editing()) return;
  state.shown = t;
  const token = ++shows;
  hidePeek();
  app.classList.remove('s-start', 'no-doc');
  docEl.innerHTML = frontMatterCard(d.frontMatter) + d.html;
  enhance(docEl);
  drawReview(d, t.showMarks, bars);
  // Titles in the file (a link's "title") become tips now, before anything (the editor) takes a copy of the page.
  adoptTitles(docEl);
  buildOutline();
  crumbs(d);
  $('live').hidden = false;
  $('st-words').textContent = `${d.words.toLocaleString()} words · ${minutes(d.words)} min`;
  $('st-eol').textContent = `UTF-8 · ${d.crlf ? 'CRLF' : 'LF'}`;
  appWindow.setTitle(`${d.title || d.name} · Visor`);
  restore(place);
  // Find's hits are marked again on the new page, near the last one when it is the same file.
  refreshFind(samePath(lastPath, d.path));
  lastPath = d.path;
  onScroll();
  syncTicks(true);
  syncFilesSoon();
  // Images are 0px tall until they load, which puts the place too high (or clamps it): once they have loaded, put the
  // reader back again, unless they have scrolled meanwhile.
  markMissingImages(docEl);
  const waiting = Array.from(docEl.querySelectorAll('img')).filter((i) => !i.complete);
  if (!waiting.length) return;
  const set = scroller.scrollTop;
  const loaded = waiting.map((i) => new Promise((r) => {
    i.addEventListener('load', r, { once: true });
    i.addEventListener('error', r, { once: true });
  }));
  Promise.all(loaded).then(() => {
    if (token !== shows || Math.abs(scroller.scrollTop - set) > 1) return;
    restore(place);
    onScroll();
    syncTicks(true);
    syncHitTicks(true);
  });
}

function showStart() {
  state.shown = null;
  lastPath = '';
  hidePeek();
  closeFind();
  app.classList.add('s-start', 'no-doc');
  app.classList.remove('s-review');
  docEl.innerHTML = '';
  syncTicks(true);
  heads = [];
  outlineEl.innerHTML = '';
  $('crumbs').innerHTML = '<span>No file open</span>';
  $('live').hidden = true;
  $('st-words').textContent = '';
  $('st-pct').textContent = '';
  $('st-eol').textContent = '';
  appWindow.setTitle('Visor');
  renderStart();
  syncFiles();
}

async function read(path: string): Promise<Doc | null> {
  try {
    return await invoke<Doc>('load', { path });
  } catch (err) {
    toast(String(err));
    return null;
  }
}

// ---- Tabs: opening, switching, closing, and following links inside one
/** Remembers where the shown tab is, before another takes the page. */
function leave() {
  const t = state.shown;
  if (!t?.doc) return;
  t.top = scroller.scrollTop;
  t.anchor = anchorNow();
  savePosition();
}

function changed() {
  renderTabs();
  syncWatch();
  saveSession(() => scroller.scrollTop);
}

/** Shows a tab: reads its file first if it was never shown or was saved while in the background. */
export async function activate(t: Tab, fragment?: string | null) {
  // The tab being edited is saved before another takes the page; a save that fails keeps it there.
  if (editingTab() === t && state.shown === t) {
    // The tab being edited is already on the page: it stays as it is (a redraw would drop what is not saved yet).
    if (fragment) scrollToId(fragment, false);
    return;
  }
  if (editingTab() && !(await finishEdit(false))) return;
  if (state.shown !== t) leave();
  state.active = t;
  if (!t.doc || t.stale) {
    const d = await read(t.path);
    if (state.active !== t) return;
    if (!d) {
      closeTab(t);
      return;
    }
    const first = !t.doc;
    t.doc = d;
    t.stale = false;
    show(t, d, first ? t.top : (t.anchor ?? t.top));
  } else {
    show(t, t.doc, t.anchor ?? t.top);
  }
  if (fragment) scrollToId(fragment, false);
  changed();
  scroller.focus({ preventScroll: true });
}

/** Opens a file in a new tab, or switches to the tab that has it. `background` leaves the open tab on screen. */
export async function openTab(path: string, opts: { background?: boolean; fragment?: string | null; nextToActive?: boolean } = {}) {
  const have = findTab(path);
  if (have) {
    if (!opts.background) await activate(have, opts.fragment);
    return;
  }
  const d = await read(path);
  if (!d) return;
  const again = findTab(d.path);
  if (again) {
    if (!opts.background) await activate(again, opts.fragment);
    return;
  }
  const t = newTab(d.path, d, placeOf(d.path));
  // A new tab never lands inside the pinned group.
  const at = Math.max(pinnedCount(), opts.nextToActive && state.active ? tabs.indexOf(state.active) + 1 : tabs.length);
  tabs.splice(at, 0, t);
  addRecent(d);
  if (opts.background) {
    changed();
    toast(`Opened ${d.name} in a new tab`);
  } else {
    await activate(t, opts.fragment);
  }
}

export function closeTab(t: Tab | null | undefined) {
  if (!t) return;
  if (editingTab() === t) {
    void finishEdit(false).then((ok) => ok && closeTab(t));
    return;
  }
  const i = tabs.indexOf(t);
  if (i < 0) return;
  if (t === state.shown) leave();
  closed.push({ path: t.path, top: t.top });
  if (closed.length > 20) closed.shift();
  tabs.splice(i, 1);
  if (t === state.active) {
    const next = tabs[i] || tabs[i - 1];
    state.active = next ?? null;
    if (next) {
      // Drawn at once, so a second click on the closed tab's x cannot reach the next tab before its file is read.
      renderTabs();
      activate(next);
      return;
    }
    showStart();
  }
  changed();
}

/** Pins or unpins a tab (its right-click menu, or a click on its thumbtack). */
export function pinTab(t: Tab | null | undefined, on: boolean) {
  if (!t) return;
  setPinned(t, on);
  changed();
}

export async function reopenClosed() {
  const p = closed.pop();
  if (!p) return;
  await openTab(p.path);
  const t = findTab(p.path);
  if (t && t === state.active) scroller.scrollTop = p.top;
}

/** Ctrl+Tab and Ctrl+Shift+Tab: the next or previous tab, round the end. */
export function cycle(step: number) {
  if (tabs.length < 2 || !state.active) return;
  const i = tabs.indexOf(state.active);
  activate(tabs[(i + step + tabs.length) % tabs.length]);
}

/** Opens a file from Files, Quick open, or a link card: its tab if one has it, else here (in the open tab, with
 * Alt+Left back), or in a new tab in front or behind. */
export async function openFile(path: string, how: 'here' | 'front' | 'background', fragment: string | null = null) {
  const have = findTab(path);
  if (have) {
    if (have !== state.active) await activate(have, fragment);
    else if (fragment) scrollToId(fragment);
    return;
  }
  if (how === 'here' && state.active) return navigate(path, fragment);
  return openTab(path, { background: how === 'background', fragment, nextToActive: true });
}

/** Follows a link to another file inside the open tab, which keeps a back and forward of its own. */
async function navigate(path: string, fragment: string | null) {
  const t = state.active;
  if (!t) return openTab(path, { fragment });
  if (samePath(t.path, path)) {
    if (fragment) scrollToId(fragment);
    return;
  }
  if (editingTab() === t && !(await finishEdit(false))) return;
  const d = await read(path);
  if (!d || state.active !== t || state.shown !== t) return;
  savePosition();
  t.back.push({ path: t.path, top: scroller.scrollTop });
  t.forward.length = 0;
  t.path = d.path;
  t.doc = d;
  t.anchor = null;
  t.stale = false;
  show(t, d, placeOf(d.path));
  if (fragment) scrollToId(fragment, false);
  addRecent(d);
  changed();
}

export async function goBack(dir: -1 | 1) {
  const t = state.active;
  if (!t) return;
  const from = dir < 0 ? t.back : t.forward;
  const to = dir < 0 ? t.forward : t.back;
  const place = from[from.length - 1];
  if (!place) return;
  if (editingTab() === t && !(await finishEdit(false))) return;
  const d = await read(place.path);
  if (!d || state.active !== t || state.shown !== t || from[from.length - 1] !== place) return;
  from.pop();
  savePosition();
  to.push({ path: t.path, top: scroller.scrollTop });
  t.path = d.path;
  t.doc = d;
  t.anchor = null;
  t.stale = false;
  show(t, d, place.top);
  changed();
}

/** A file was saved: redraw it in place if its tab is open, or mark the background tabs that hold it. */
export async function fileChanged(path: string) {
  let mark = false;
  for (const t of tabs) {
    if (!samePath(t.path, path)) continue;
    // The tab being edited is never drawn over: the edit asks what to do when its file changed under it.
    if (t === editingTab()) {
      void diskChanged(path);
      continue;
    }
    // Live reload off (Settings): the open tab gets the dot a background tab gets, and F5 shows the save.
    if (t === state.active && t === state.shown && prefs.live) await reload(true);
    else {
      t.stale = true;
      mark = true;
    }
  }
  if (mark) renderTabs();
}

export async function reload(pulse: boolean) {
  const t = state.active;
  if (!t?.doc || state.shown !== t) return;
  if (editingTab() === t && !(await finishEdit(false))) return;
  const keep = anchorNow();
  const d = await read(t.path);
  if (!d || state.active !== t || state.shown !== t) return;
  t.doc = d;
  t.stale = false;
  show(t, d, keep);
  renderTabs();
  if (pulse) {
    const live = $('live');
    live.classList.remove('pulse');
    void live.offsetWidth;
    live.classList.add('pulse');
    live.dataset.tip = `Updated ${new Date().toLocaleTimeString()}`;
  }
}

export async function pickAndOpen() {
  const path = await invoke<string | null>('pick_file', { near: current()?.path ?? null });
  if (path) openTab(path);
}

/** "Mark as read": the version on the page becomes the one last read, and its marks clear. */
export async function markRead() {
  const t = state.shown;
  if (!t || t !== state.active) return;
  // While editing, what is typed is saved first, so the version marked as read is the one on disk.
  const wasEditing = editing();
  if (wasEditing && !(await saveEdits())) return;
  const d = t.doc;
  if (!d || state.shown !== t) return;
  if (!d.review) return toast('Nothing changed since you last read it');
  try {
    d.readAt = await invoke<number>('mark_read', { path: d.path, version: d.version });
  } catch (err) {
    return toast(String(err));
  }
  if (state.shown !== t || t.doc !== d) return;
  d.review = null;
  if (editing()) {
    clearMarks();
    refreshOutline();
  } else show(t, d, anchorNow());
  renderTabs();
  toast('Marked as read');
}

/** Draws the open tab again where it is (review marks turned on or off). */
export function redrawShown() {
  const t = state.shown;
  if (t?.doc && !editing()) show(t, t.doc, anchorNow());
}

/** A mostly rewritten file: mark every changed block anyway. */
export function showAllMarks() {
  const t = state.shown;
  if (!t?.doc || editing()) return;
  t.showMarks = true;
  show(t, t.doc, anchorNow());
}

export function scrollToId(id: string, smooth = true) {
  const el = inDoc(id) || inDoc(id.toLowerCase());
  if (!el) return toast(`No section "${id}" in this file`);
  scroller.scrollTo({ top: topOf(el) - 14, behavior: smooth ? 'smooth' : 'auto' });
}

// ---- Scroll: outline, progress, the ruler, and the place kept per file
function readPositions(): Record<string, number> {
  return readStore<Record<string, number>>('places', {});
}
/** Where a file opens: where you left it, unless Settings says not to remember. */
function placeOf(path: string): number {
  return prefs.remember ? readPositions()[path.toLowerCase()] || 0 : 0;
}
function savePosition() {
  const d = current();
  if (!d || !prefs.remember) return;
  const all = readPositions();
  const key = d.path.toLowerCase();
  delete all[key];
  all[key] = Math.round(scroller.scrollTop);
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete all[k];
  writeStore('places', all);
}
let posTimer = 0;

export function onScroll() {
  const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
  const frac = Math.min(1, scroller.scrollTop / max);
  const pct = Math.round(frac * 100);
  // The heading the reader is under; above the first one (front matter pushes it down) the first is lit, and at the
  // very end the last heading on screen, which may never reach the top edge.
  let active = heads.length ? 0 : -1;
  for (let i = 0; i < heads.length; i++) {
    if (topOf(heads[i]) <= scroller.scrollTop + 90) active = i;
    else break;
  }
  if (scroller.scrollHeight - scroller.clientHeight > 4 && scroller.scrollTop >= max - 2) {
    for (let i = heads.length - 1; i > active; i--) {
      if (topOf(heads[i]) <= scroller.scrollTop + scroller.clientHeight - 40) { active = i; break; }
    }
  }
  outlineEl.querySelectorAll<HTMLElement>('.ol-item').forEach((item) => {
    const on = Number(item.dataset.i) === active;
    if (on && !item.classList.contains('on')) item.scrollIntoView({ block: 'nearest' });
    item.classList.toggle('on', on);
  });
  ($('prog') as HTMLElement).style.width = `${pct}%`;
  ($('focus-prog') as HTMLElement).style.width = `${pct}%`;
  $('prog-pct').textContent = `${pct}% read`;
  $('focus-pct').textContent = `${pct}%`;
  const d = current();
  if (d) {
    const left = Math.round(minutes(d.words) * (1 - frac));
    $('prog-left').textContent = frac >= 0.995 ? 'Done' : left > 0 ? `${left} min left` : 'Under a minute left';
    $('st-pct').textContent = `${pct}%`;
  }
  syncTicks();
  syncHitTicks();
  const ruler = $('ruler');
  const thumb = $('thumb');
  const visible = scroller.clientHeight / Math.max(scroller.scrollHeight, 1);
  thumb.style.display = visible >= 1 ? 'none' : '';
  const h = Math.max(24, ruler.clientHeight * visible);
  thumb.style.height = `${h}px`;
  thumb.style.top = `${(ruler.clientHeight - h) * frac}px`;
  clearTimeout(posTimer);
  posTimer = window.setTimeout(() => {
    savePosition();
    if (state.shown) saveSession(() => scroller.scrollTop);
  }, 400);
}

/** Before the window closes: the open tab's place, and the session, written at once. */
export async function saveAll() {
  savePosition();
  await Promise.all([saveSession(() => scroller.scrollTop, true), flushStore()]);
}

// ---- Recent files
export interface Recent { path: string; name: string; folders: string[]; at: number; title?: string | null }
function addRecent(d: Doc) {
  const list = readStore<Recent[]>('recent', []).filter((r) => !samePath(r.path, d.path));
  list.unshift({ path: d.path, name: d.name, folders: d.folders, at: Date.now(), title: d.title });
  writeStore('recent', list.slice(0, 30));
}
/** A file was renamed: its tabs, their back and forward, the closed tabs, the recent list, and the
 * place kept for it follow the new path; the watcher is told; the page's title and breadcrumbs say the new name. */
export function renamed(from: string, to: string) {
  const name = baseName(to);
  for (const t of tabs) {
    if (samePath(t.path, from)) {
      t.path = to;
      if (t.doc) t.doc = { ...t.doc, path: to, name };
    }
    for (const p of [...t.back, ...t.forward]) if (samePath(p.path, from)) p.path = to;
  }
  for (const p of closed) if (samePath(p.path, from)) p.path = to;
  const list = readStore<Recent[]>('recent', []);
  if (list.some((r) => samePath(r.path, from))) {
    writeStore('recent', list.map((r) => (samePath(r.path, from) ? { ...r, path: to, name } : r)));
  }
  const all = readPositions();
  const key = from.toLowerCase();
  if (key in all) {
    all[to.toLowerCase()] = all[key];
    if (to.toLowerCase() !== key) delete all[key];
    writeStore('places', all);
  }
  const d = current();
  if (d && samePath(d.path, to)) {
    crumbs(d);
    appWindow.setTitle(`${d.title || d.name} · Visor`);
  }
  changed();
  syncFilesSoon();
}

// ---- Links in the page: a click follows the link in this tab; Ctrl+click or a middle click opens a new tab behind
// this one, and Ctrl+Shift+click opens it in front.
export async function followLink(a: HTMLAnchorElement, how: 'here' | 'background' | 'front') {
  const href = a.getAttribute('href') || '';
  const d = current();
  if (a.classList.contains('anchor')) {
    const id = href.slice(1);
    if (d) await navigator.clipboard.writeText(`${d.path}#${id}`);
    toast('Link to this section copied');
    scrollToId(decodeURIComponent(id));
    return;
  }
  if (href.startsWith('#')) return scrollToId(decodeURIComponent(href.slice(1)));
  if (/^(https?:|mailto:)/i.test(href)) {
    invoke('open_url', { url: href }).catch((err) => toast(String(err)));
    return;
  }
  if (!d) return;
  const t = await invoke<{ kind: string; path: string; fragment: string | null }>('resolve_link', { from: d.path, href });
  if (t.kind === 'doc') {
    if (how === 'here') navigate(t.path, t.fragment);
    else openTab(t.path, { background: how === 'background', fragment: t.fragment, nextToActive: true });
  } else if (t.kind === 'missing') toast(`Not found: ${decodeURIComponent(href)}`);
  else invoke('open_path', { path: t.path }).catch((err) => toast(String(err)));
}

// ---- Start: the saved tabs come back, then the files Visor was started with open (or switch to their tab).
/** Dots on the tabs restored from the session whose files changed since they were last read (they load lazily). */
async function markUnread() {
  const waiting = tabs.filter((t) => !t.doc);
  if (!waiting.length) return;
  const flags = await invoke<boolean[]>('unread', { paths: waiting.map((t) => t.path) }).catch(() => [] as boolean[]);
  waiting.forEach((t, i) => (t.unread = !!flags[i]));
  renderTabs();
}

async function start() {
  // Visor's own tooltips before anything is drawn: no native title tip ever shows.
  wireTooltips();
  applyPrefs();
  // Windows switched between dark and light: the System theme follows.
  onSystemTheme(() => prefs.theme === 'system' && applyPrefs());
  await wire();
  const [session, files] = await Promise.all([loadSession(), invoke<string[]>('take_start_files')]);
  for (const s of session.tabs) {
    if (findTab(s.path)) continue;
    const t = newTab(s.path, null, s.top);
    t.pinned = !!s.pinned;
    tabs.push(t);
  }
  // Pinned tabs first, should a hand-edited session have them out of order.
  tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  window.setInterval(() => updateBarTimes(current()), 30_000);
  for (const f of files) await openTab(f);
  // No start file (or none could be read): the tab that was open last time.
  if (!state.active && tabs.length) await activate(tabs[Math.min(session.active, tabs.length - 1)]);
  if (!state.active) {
    showStart();
    changed();
  }
  // Rust shows the window in front (behind everything in a quiet test run: tray.rs quiet()).
  requestAnimationFrame(() => void invoke('bring_forward'));
  markUnread();
}

start();
