// Quick open (Ctrl+P): find a file by its name or title in the open file's folder (and a few levels below it), your
// recent files, and pinned folders, or a heading in the open file (type # first for headings only). Enter opens it here
// (Alt+Left comes back), Ctrl+Enter in a new tab. The chips say which source the picked row is from; clicking one
// searches only that source, and clicking it again searches them all.
import { invoke } from './bridge.js';
import { $, svg } from './dom.js';
import { type Entry, homeFolder, syncFiles } from './files.js';
import { esc, shortAge } from './format.js';
import { current, docEl, openFile, type Recent, scrollToId } from './reader.js';
import { MARK_TIP, type MarkKind, shownText } from './review.js';
import { readStore } from './store.js';
import { findTab, tileFor } from './tabs.js';

type Scope = 'folder' | 'recent' | 'pinned';
interface Row {
  scope: Scope | 'heading';
  path: string;
  name: string;
  title: string | null;
  /** The second line: folders, then the title (or, for a heading, the file and its section). */
  folders: string[];
  age: number | null;
  mark: MarkKind | null;
  /** A heading's id in the open file. */
  id?: string;
  score: number;
}
interface Index { files: Entry[]; more: boolean }

/** The pinned folders (the start screen's tiles, Files' pin, Open folder), in %LOCALAPPDATA%\Visor\pins.json. */
const LIMITS = { folder: 8, recent: 6, pinned: 6, heading: 6 };

const app = $('app');
const input = $<HTMLInputElement>('qo-in');
const listEl = $('qo-list');
let rows: Row[] = [];
let sel = 0;
let narrow: Scope | null = null;
/** A pinned folder's tile opened Quick open over that one folder. */
let only: string | null = null;
/** The row was picked with the arrows or the pointer: a redraw (an index arriving) keeps it picked. */
let picked = false;
/** Indexes by folder, kept a little while so typing and reopening stay instant. */
const indexes = new Map<string, { at: number; index: Index }>();
const asking = new Set<string>();

export const quickOpen = () => app.classList.contains('s-palette');

/** Opens Quick open; `folder` searches only that folder (a pinned folder's tile, or Open folder). */
export function openQuick(folder?: string) {
  if (quickOpen() && !folder) {
    input.select();
    return;
  }
  app.classList.add('s-palette');
  only = folder ?? null;
  narrow = only ? 'pinned' : null;
  input.value = '';
  sel = 0;
  picked = false;
  input.focus();
  draw();
  for (const dir of dirs()) fetchIndex(dir);
  // The change dots come from the Files listing, which leaves them out while Files is hidden.
  if (!homeFolder()) syncFiles(true).then(() => quickOpen() && homeFolder() && draw());
}

export function closeQuick(refocus = true) {
  if (!quickOpen()) return;
  app.classList.remove('s-palette');
  if (refocus) $('scroller').focus({ preventScroll: true });
}

export function pins(): string[] {
  return readStore<string[]>('pins', []).filter((p) => typeof p === 'string');
}
/** The folders the Pinned source searches: the one a tile opened, else every pinned folder. */
const pinned = () => (only ? [only] : pins());

/** The folders whose index a search needs: the open file's and the pinned ones. */
function dirs(): string[] {
  const d = current();
  return [...(d ? [d.dir] : []), ...pinned()];
}

async function fetchIndex(dir: string) {
  const key = dir.toLowerCase();
  const have = indexes.get(key);
  if ((have && Date.now() - have.at < 15_000) || asking.has(key)) return;
  asking.add(key);
  try {
    const index = await invoke<Index>('index_folder', { dir });
    indexes.set(key, { at: Date.now(), index });
    if (indexes.size > 12) indexes.delete(indexes.keys().next().value!);
    if (quickOpen()) draw();
  } catch {
    // A folder that cannot be read (a pin to a folder since deleted) just adds nothing.
  } finally {
    asking.delete(key);
  }
}

// ---- Matching: every word of the query must be in the name, the title, or the folders. A word at the start of the
// name counts most, then anywhere in the name, then in the title, then in the folders.
function wordsOf(q: string): string[] {
  return q.toLowerCase().split(/\s+/).filter(Boolean);
}

function startsWord(hay: string, at: number): boolean {
  return at === 0 || !/[\p{L}\p{N}]/u.test(hay[at - 1]);
}

function score(words: string[], name: string, title: string | null, folders: string[]): number {
  const n = name.toLowerCase();
  const t = (title || '').toLowerCase();
  const f = folders.join(' ').toLowerCase();
  let total = 0;
  for (const w of words) {
    const inName = n.indexOf(w);
    const inTitle = t.indexOf(w);
    if (inName >= 0) total += 10 + (inName === 0 ? 6 : startsWord(n, inName) ? 3 : 0);
    else if (inTitle >= 0) total += 6 + (startsWord(t, inTitle) ? 2 : 0);
    else if (f.includes(w)) total += 2;
    else return -1;
  }
  return total;
}

/** The text with the first match of each word bold (a match at a word's start first). */
function hl(text: string, words: string[]): string {
  const lower = text.toLowerCase();
  const spans: [number, number][] = [];
  for (const w of words) {
    let at = -1;
    for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + 1)) {
      if (at < 0) at = i;
      if (startsWord(lower, i)) {
        at = i;
        break;
      }
    }
    if (at >= 0) spans.push([at, at + w.length]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let out = '';
  let pos = 0;
  for (const [s, e] of spans) {
    if (s < pos) continue;
    out += esc(text.slice(pos, s)) + `<b class="m">${esc(text.slice(s, e))}</b>`;
    pos = e;
  }
  return out + esc(text.slice(pos));
}

function search(): Row[] {
  const raw = input.value.trim();
  const headingsOnly = raw.startsWith('#');
  const words = wordsOf(headingsOnly ? raw.slice(1) : raw);
  const out: Row[] = [];
  const seen = new Set<string>();
  const marks = new Map((homeFolder()?.files ?? []).map((e) => [e.path.toLowerCase(), e.mark] as const));
  const add = (scope: Scope, e: { path: string; name: string; title?: string | null; folders: string[] }, age: number | null, list: Row[]) => {
    const key = e.path.toLowerCase();
    if (seen.has(key)) return;
    const s = words.length ? score(words, e.name, e.title ?? null, e.folders) : 0;
    if (s < 0) return;
    // A little for a file saved lately, so ties go to what you are working on.
    const fresh = age && Date.now() - age < 86_400_000 ? 1 : 0;
    list.push({ scope, path: e.path, name: e.name, title: e.title ?? null, folders: e.folders, age, mark: marks.get(key) ?? null, score: s + fresh });
  };
  const take = (list: Row[], limit: number) => {
    list.sort((a, b) => b.score - a.score || (b.age ?? 0) - (a.age ?? 0));
    for (const r of list.slice(0, limit)) {
      seen.add(r.path.toLowerCase());
      out.push(r);
    }
  };
  const d = current();
  if (!headingsOnly) {
    if (!narrow || narrow === 'folder') {
      const ix = d ? indexes.get(d.dir.toLowerCase())?.index : null;
      const list: Row[] = [];
      for (const e of ix?.files ?? []) add('folder', e, e.modified, list);
      take(list, narrow ? 60 : LIMITS.folder);
    }
    if (!narrow || narrow === 'recent') {
      const list: Row[] = [];
      for (const r of readStore<Recent[]>('recent', [])) add('recent', r, r.at, list);
      take(list, narrow ? 30 : LIMITS.recent);
    }
    if (!narrow || narrow === 'pinned') {
      const list: Row[] = [];
      for (const p of pinned()) for (const e of indexes.get(p.toLowerCase())?.index.files ?? []) add('pinned', e, e.modified, list);
      take(list, narrow ? 60 : LIMITS.pinned);
    }
  }
  if (d && !narrow && (headingsOnly || words.length)) {
    // Headings in the open file, with the section each sits in.
    const list: Row[] = [];
    let section = '';
    docEl.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]').forEach((h) => {
      const text = shownText(h).trim();
      const level = Number(h.tagName[1]);
      if (level <= 2) section = text;
      const s = words.length ? score(words, text, null, []) : 0;
      if (s < 0) return;
      list.push({ scope: 'heading', path: d.path, name: text, title: null, folders: [d.name, ...(level > 2 && section ? [section] : [])], age: null, mark: null, id: h.id, score: s });
    });
    if (words.length) list.sort((a, b) => b.score - a.score);
    out.push(...list.slice(0, headingsOnly ? 80 : LIMITS.heading));
  }
  return out;
}

const SECTION = { folder: 'This folder', recent: 'Recent', pinned: 'Pinned', heading: 'Headings in this file' };

const keyOf = (r: Row | undefined) => (r ? `${r.scope}|${r.path.toLowerCase()}|${r.id ?? ''}` : '');

function draw() {
  const was = picked ? keyOf(rows[sel]) : '';
  rows = search();
  const again = was ? rows.findIndex((r) => keyOf(r) === was) : -1;
  sel = again >= 0 ? again : Math.min(sel, Math.max(0, rows.length - 1));
  const raw = input.value.trim();
  const words = wordsOf(raw.startsWith('#') ? raw.slice(1) : raw);
  const d = current();
  let html = '';
  let last = '';
  rows.forEach((r, i) => {
    if (r.scope !== last) {
      last = r.scope;
      const label = r.scope === 'folder' && d
        ? `${SECTION.folder} · ${esc(d.folders[d.folders.length - 1] || d.dir)}`
        : r.scope === 'pinned' && only ? `${SECTION.pinned} · ${esc(only.split(/[\\/]/).filter(Boolean).pop() || only)}` : SECTION[r.scope];
      html += `<div class="pal-sec">${label}</div>`;
    }
    if (r.scope === 'heading') {
      html += `<div class="pal-row${i === sel ? ' on' : ''}" data-i="${i}"><span class="ftile amber">${svg('i-hash')}</span><div><div class="t">${hl(r.name, words)}</div><div class="p">${esc(r.folders.join(' · '))}</div></div><span class="r"><kbd>#</kbd></span></div>`;
      return;
    }
    const open = !!findTab(r.path);
    const right = open
      ? `<span class="cdot open"></span>Open`
      : `${r.mark ? `<span class="cdot ${r.mark}" data-tip="${MARK_TIP[r.mark]}"></span>` : ''}${shortAge(r.age)}`;
    const where = r.folders.map(esc).join(' › ');
    const second = r.title ? `${where} · ${hl(r.title, words)}` : where;
    html += `<div class="pal-row${i === sel ? ' on' : ''}" data-i="${i}" data-tip="${esc(r.path)}"><span class="ftile ${tileFor(r.path)}">${svg('i-file')}</span><div><div class="t">${hl(r.name, words)}</div><div class="p">${second}</div></div><span class="r">${right}</span></div>`;
  });
  if (!rows.length) {
    const waiting = (d && !indexes.has(d.dir.toLowerCase()) && (!narrow || narrow === 'folder')) || (narrow === 'pinned' && pinned().some((p) => !indexes.has(p.toLowerCase())));
    html = `<div class="empty">${waiting ? 'Reading the folder…' : narrow === 'pinned' && !pinned().length ? 'No pinned folders yet.' : raw ? 'Nothing matches.' : only ? 'No Markdown files in this folder.' : 'Open a file to search its folder; your recent files show here.'}</div>`;
  }
  listEl.innerHTML = html;
  listEl.querySelector('.pal-row.on')?.scrollIntoView({ block: 'nearest' });
  drawScope();
  const ix = d ? indexes.get(d.dir.toLowerCase())?.index : null;
  $('qo-note').textContent = ix?.more ? `Searched the first ${ix.files.length.toLocaleString()} files` : 'Searches names and titles';
}

/** The chip of the picked row's source is lit; a chip searched alone is lit and ringed. */
function drawScope() {
  const at = rows[sel]?.scope;
  $('qo-scope').querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    const s = b.dataset.scope as Scope;
    b.classList.toggle('on', narrow ? narrow === s : at === s);
    b.classList.toggle('only', narrow === s);
    b.disabled = s === 'folder' && !current();
  });
}

function move(by: number) {
  if (!rows.length) return;
  picked = true;
  sel = Math.max(0, Math.min(rows.length - 1, sel + by));
  listEl.querySelectorAll('.pal-row').forEach((el) => el.classList.toggle('on', Number((el as HTMLElement).dataset.i) === sel));
  listEl.querySelector('.pal-row.on')?.scrollIntoView({ block: 'nearest' });
  drawScope();
}

function choose(i: number, how: 'here' | 'front' | 'background') {
  const r = rows[i];
  if (!r) return;
  closeQuick(false);
  if (r.scope === 'heading') scrollToId(r.id!);
  else openFile(r.path, how);
  $('scroller').focus({ preventScroll: true });
}

export function wireQuick() {
  let timer = 0;
  let pending = false;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    sel = 0;
    picked = false;
    pending = true;
    timer = window.setTimeout(() => {
      pending = false;
      draw();
    }, 60);
  });
  input.addEventListener('keydown', (e) => {
    // The palette's keys stay in the palette (Ctrl+W, Ctrl+Tab, and the rest wait until it closes), and the browser's
    // own (F5 reload, Ctrl+F, Ctrl+R) do nothing; editing keys work in the box as anywhere.
    e.stopPropagation();
    const editing = e.ctrlKey && !e.altKey && (/^[acvxzy]$/i.test(e.key) || ['ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', 'Home', 'End'].includes(e.key));
    if ((e.ctrlKey || e.altKey || /^F\d+$/.test(e.key)) && !editing) e.preventDefault();
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'PageDown') move(8);
    else if (e.key === 'PageUp') move(-8);
    else if (e.key === 'Enter') {
      // Typed faster than the list redrew: search what is typed now.
      clearTimeout(timer);
      if (pending) {
        pending = false;
        draw();
      }
      choose(sel, e.ctrlKey ? 'front' : 'here');
    } else if (e.key === 'Escape' || (e.ctrlKey && e.key.toLowerCase() === 'p')) closeQuick();
    else return;
    e.preventDefault();
  });
  // A click anywhere in the palette but its box keeps the cursor in the box.
  $('palette').addEventListener('mousedown', (e) => {
    if (e.target !== input) e.preventDefault();
  });
  listEl.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.pal-row');
    if (row) choose(Number(row.dataset.i), e.ctrlKey ? (e.shiftKey ? 'front' : 'background') : 'here');
  });
  listEl.addEventListener('mousemove', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.pal-row');
    const i = row ? Number(row.dataset.i) : -1;
    if (i >= 0 && i !== sel) move(i - sel);
  });
  $('qo-scope').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-scope]');
    if (!b || b.disabled) return;
    const s = b.dataset.scope as Scope;
    narrow = narrow === s ? null : s;
    // A tile's one folder gives way to every pinned folder once a chip is clicked.
    if (only) {
      only = null;
      for (const p of pins()) fetchIndex(p);
    }
    sel = 0;
    draw();
    input.focus();
  });
  $('scrim').addEventListener('click', () => closeQuick());
  $('b-quick').addEventListener('click', () => openQuick());
}
