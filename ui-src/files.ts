// The side panel's Files tab: the Markdown files in the open file's folder, each with its age and a dot when it changed
// since you last read it, and the subfolders to walk into (Up goes back). It follows the open tab; a click opens a
// file here (Alt+Left comes back), Ctrl+click or a middle click opens it in a new tab.
import { invoke } from './bridge.js';
import { $, svg, toast } from './dom.js';
import { esc, samePath, shortAge } from './format.js';
import { applyPrefs, prefs, savePrefs } from './prefs.js';
import { current, openFile } from './reader.js';
import { MARK_TIP, type MarkKind } from './review.js';
import { isPinned, pin, unpin } from './start.js';
import { tileFor } from './tabs.js';

export interface Entry {
  path: string;
  name: string;
  folders: string[];
  title: string | null;
  modified: number | null;
  mark: MarkKind | null;
  /** Not Markdown (Settings lists other files too): it opens in its own app. */
  other?: boolean;
}
interface Sub { path: string; name: string; count: number }
interface Folder { dir: string; name: string; parent: string | null; parentName: string | null; subs: Sub[]; files: Entry[]; more: boolean; details?: boolean }

/** The folder listed, and the open file's folder (they differ while you walk into a subfolder or up). */
let shown: Folder | null = null;
let homeDir: string | null = null;
let viewDir: string | null = null;
let asked = 0;
/** A listing is on its way; another asked for meanwhile runs once after it, with whatever is wanted then. */
let busy = false;
let again = false;
/** The folder and lit file last scrolled to, so a relisting does not pull the list back while you scroll it. */
let litKey = '';

/** Files shows: list it all. Hidden, only its tab's count is wanted, which reads no file. */
function paneShown() {
  return prefs.pane === 'files' && prefs.rail;
}

/** The open file's folder as last listed: Quick open takes its dots from here. */
export function homeFolder(): Folder | null {
  return shown && shown.details && homeDir && samePath(shown.dir, homeDir) ? shown : null;
}

/** Lists the folder again (its dots and the lit row change with a save, Mark as read, or a tab switch): the open
 * file's, which a tab switch to another folder follows, or the one walked into. `details` asks for titles and dots
 * even while Files is hidden (Quick open shows them). */
export async function syncFiles(details = false) {
  const dir = current()?.dir ?? null;
  if (!dir) {
    asked++;
    homeDir = viewDir = null;
    shown = null;
    draw();
    return;
  }
  if (!homeDir || !samePath(homeDir, dir)) {
    homeDir = dir;
    viewDir = dir;
  }
  await list(details || paneShown());
}

let timer = 0;
/** Lists again soon: several triggers in a row (a reload, then Mark as read) make one listing. */
export function syncFilesSoon() {
  clearTimeout(timer);
  timer = window.setTimeout(() => syncFiles(), 250);
}

let againDetails = false;
async function list(details: boolean) {
  if (busy) {
    again = true;
    againDetails ||= details;
    return;
  }
  const dir = viewDir;
  if (!dir) return;
  busy = true;
  const ask = ++asked;
  let failed: unknown = null;
  try {
    const f = await invoke<Folder>('list_folder', { dir, details, others: prefs.otherFiles });
    if (ask === asked && viewDir && samePath(dir, viewDir)) {
      f.details = details;
      shown = f;
      draw();
    }
  } catch (err) {
    failed = err;
  } finally {
    busy = false;
  }
  if (failed && ask === asked && viewDir && samePath(dir, viewDir)) {
    shown = null;
    if (homeDir && !samePath(dir, homeDir)) {
      toast(String(failed));
      viewDir = homeDir;
      again = true;
      againDetails = details;
    } else draw();
  }
  if (again) {
    const d = againDetails || paneShown();
    again = againDetails = false;
    await list(d);
  }
}

function draw() {
  const head = $('fl-head');
  const listEl = $('files');
  const n = $('files-n');
  const f = shown;
  // A name is being typed over (Rename): the list is drawn when that ends.
  if (listEl.querySelector('.rn-in')) return;
  // A count-only listing leaves the drawn list as it was (Files is hidden, and shows a full listing when opened).
  if (f && !f.details) {
    const count = f.files.filter((e) => !e.other).length;
    n.hidden = count === 0;
    n.textContent = String(count);
    return;
  }
  if (!f) {
    head.innerHTML = '';
    listEl.innerHTML = `<div class="empty">${current() ? 'This folder could not be listed.' : 'Open a file to see its folder here.'}</div>`;
    n.hidden = true;
    $('fl-count').textContent = '';
    $('fl-changed').textContent = '';
    return;
  }
  const away = !!homeDir && !samePath(f.dir, homeDir);
  const parent = f.parent && f.parentName ? `<span class="pn" data-dir="${esc(f.parent)}" data-tip="${esc(f.parent)}">${esc(f.parentName)}</span> › ` : '';
  head.innerHTML =
    `${svg('i-folder')}<span class="crumb" data-tip="${esc(f.dir)}">${parent}<b>${esc(f.name)}</b></span>` +
    (isPinned(f.dir)
      ? `<button class="up pin-btn on" type="button" data-unpin="${esc(f.dir)}" data-tip="Pinned to the start screen (click to unpin)">${svg('i-pin')}</button>`
      : `<button class="up pin-btn" type="button" data-pin="${esc(f.dir)}" data-tip="Pin this folder to the start screen">${svg('i-pin')}</button>`) +
    (away ? `<button class="up" type="button" data-dir="${esc(homeDir!)}" data-tip="Back to the open file's folder">${svg('i-back')}</button>` : '') +
    (f.parent ? `<button class="up" type="button" data-dir="${esc(f.parent)}" data-tip="Up a folder">${svg('i-up')}</button>` : '');
  const d = current();
  const subs = f.subs
    .map((s) => `<div class="fl-item dir" data-dir="${esc(s.path)}" data-tip="${esc(s.path)}"><span class="ftile">${svg('i-folder')}</span><span class="nm">${esc(s.name)}</span><span class="meta">${s.count ? s.count : ''}${svg('i-right')}</span></div>`)
    .join('');
  const files = f.files
    .map((e) => {
      if (e.other) {
        return `<div class="fl-item other" data-path="${esc(e.path)}" data-other="1" data-tip="${esc(e.path)}
Opens in its own app"><span class="ftile grey">${svg('i-file')}</span><span class="nm">${esc(e.name)}</span><span class="meta">${shortAge(e.modified)}</span></div>`;
      }
      const on = !!d && samePath(d.path, e.path);
      const dot = e.mark ? `<span class="cdot ${e.mark}" data-tip="${MARK_TIP[e.mark]}"></span>` : '';
      const tip = e.title ? `${e.title}\n${e.path}` : e.path;
      return `<div class="fl-item${on ? ' on' : ''}" data-path="${esc(e.path)}" data-tip="${esc(tip)}"><span class="ftile ${tileFor(e.path)}">${svg('i-file')}</span><span class="nm">${esc(e.name)}</span><span class="meta">${dot}${shortAge(e.modified)}</span></div>`;
    })
    .join('');
  listEl.innerHTML =
    subs +
    (subs && files ? '<div class="fl-sub">Markdown</div>' : '') +
    (files || `<div class="empty">No Markdown files in ${esc(f.name)}.</div>`);
  const key = `${f.dir}|${d?.path ?? ''}`.toLowerCase();
  if (key !== litKey) {
    litKey = key;
    listEl.querySelector('.fl-item.on')?.scrollIntoView({ block: 'nearest' });
  }
  const md = (x: Folder) => x.files.filter((e) => !e.other).length;
  const count = md(f);
  const home = homeFolder();
  n.hidden = !away && count === 0;
  n.textContent = String(home ? md(home) : count);
  $('fl-count').textContent = `${count.toLocaleString()}${f.more ? '+' : ''} Markdown file${count === 1 ? '' : 's'}`;
  const changed = f.files.filter((e) => e.mark).length;
  $('fl-changed').textContent = changed ? `${changed} changed` : '';
}

function go(dir: string) {
  viewDir = dir;
  // Whatever was on its way was for the folder left.
  asked++;
  list(true);
}

/** The folder Files lists now (the open file's, or one walked into). */
export const filesDir = (): string | null => shown?.dir ?? viewDir;
/** Files' folder menu: Refresh reads the folder again. */
export function refreshFiles() {
  if (viewDir) go(viewDir);
  else void syncFiles();
}
export const redrawFiles = () => draw();
export const goFolder = (dir: string) => go(dir);

function showPane(pane: 'outline' | 'files') {
  prefs.pane = pane;
  savePrefs();
  applyPrefs();
  if (pane === 'files') syncFiles();
}

export function wireFiles() {
  $('railseg').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-pane]');
    if (b) showPane(b.dataset.pane as 'outline' | 'files');
  });
  $('fl-head').addEventListener('click', (e) => {
    const p = (e.target as HTMLElement).closest<HTMLElement>('[data-pin], [data-unpin]');
    if (p) {
      if (p.dataset.pin) pin(p.dataset.pin);
      else unpin(p.dataset.unpin!);
      draw();
      return;
    }
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-dir]');
    if (t?.dataset.dir) go(t.dataset.dir);
  });
  const listEl = $('files');
  listEl.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.fl-item');
    if (!row) return;
    if (row.dataset.dir) return go(row.dataset.dir);
    if (row.dataset.other) {
      invoke('open_path', { path: row.dataset.path }).catch((err) => toast(String(err)));
      return;
    }
    if (row.dataset.path) openFile(row.dataset.path, e.ctrlKey ? (e.shiftKey ? 'front' : 'background') : 'here');
  });
  listEl.addEventListener('mousedown', (e) => {
    if (e.button === 1) e.preventDefault();
  });
  listEl.addEventListener('auxclick', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.fl-item');
    if (e.button === 1 && row?.dataset.path && !row.dataset.other) openFile(row.dataset.path, 'background');
  });
  // New files an agent wrote show up when you come back to the window, and every half minute while Files shows.
  window.addEventListener('focus', () => syncFiles());
  window.setInterval(() => {
    if (prefs.pane === 'files' && prefs.rail && document.visibilityState === 'visible') syncFiles();
  }, 30_000);
}
