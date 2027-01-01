// The tabs: what each one holds (its file, its place, its own back and forward), the strip in the title bar, and the
// session saved so the tabs come back after a restart. The reader (reader.ts) decides what opening, switching, and
// closing do to the page.
import { type Doc, invoke } from './bridge.js';
import { $, svg } from './dom.js';
import { baseName, esc, samePath } from './format.js';
import { prefs } from './prefs.js';

/** Where the reader is: the heading at the top edge and how far below it, so a redraw can put it back. */
export interface Anchor { id: string | null; offset: number; top: number }
export interface Place { path: string; top: number }

export interface Tab {
  id: number;
  path: string;
  /** The file as last read; null until the tab is first shown (tabs restored from the session load lazily). */
  doc: Doc | null;
  /** The place to come back to when the tab is not on screen. */
  top: number;
  anchor: Anchor | null;
  back: Place[];
  forward: Place[];
  /** Saved on disk while the tab was in the background: it reloads when shown, and shows a dot meanwhile. */
  stale: boolean;
  /** Not read yet (restored from the session), and its file changed since it was last read. */
  unread: boolean;
  /** A mostly rewritten file shows its marks only after "Show marks"; that holds across reloads of the tab. */
  showMarks: boolean;
  /** Pinned: kept at the left of the strip, wearing a thumbtack in the close button's place, and left
   * open by Close other tabs, Close tabs to the left or right, and Close all tabs. */
  pinned: boolean;
}

export const tabs: Tab[] = [];
/** `active` is the tab picked (lit in the strip); `shown` is the one whose file is on the page. They differ only while
 * a picked tab's file is being read. */
export const state: { active: Tab | null; shown: Tab | null } = { active: null, shown: null };
/** Recently closed tabs, for Ctrl+Shift+T. */
export const closed: Place[] = [];

let nextId = 1;
export function newTab(path: string, doc: Doc | null, top: number): Tab {
  return { id: nextId++, path, doc, top, anchor: null, back: [], forward: [], stale: false, unread: false, showMarks: false, pinned: false };
}

/** How many tabs are pinned: they are always the first ones in the strip. */
export const pinnedCount = () => tabs.filter((t) => t.pinned).length;

/** Pins or unpins a tab: a pinned one moves to the end of the pinned group, an unpinned one to just after it. */
export function setPinned(t: Tab, on: boolean) {
  if (t.pinned === on || !tabs.includes(t)) return;
  tabs.splice(tabs.indexOf(t), 1);
  const at = pinnedCount();
  t.pinned = on;
  tabs.splice(at, 0, t);
}

export function findTab(path: string): Tab | undefined {
  return tabs.find((t) => samePath(t.path, path));
}
export function tabById(id: number): Tab | undefined {
  return tabs.find((t) => t.id === id);
}

/** A tile color that stays with the file. */
const TILES = ['', 'violet', 'green', 'amber'];
export function tileFor(path: string): string {
  let h = 0;
  for (const c of path.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) | 0;
  return TILES[Math.abs(h) % TILES.length];
}

export function renderTabs() {
  const strip = $('tabs');
  // A tab's name is being typed over (Rename): the strip is drawn when that ends.
  if (strip.querySelector('.rn-in')) return;
  strip.innerHTML =
    tabs
      .map((t) => {
        const name = t.doc?.name || baseName(t.path);
        const on = t === state.active;
        const dot = t.stale
          ? '<span class="tdot" data-tip="Saved since you last looked: it updates when you open the tab"></span>'
          : !on && prefs.marks && (t.doc ? !!t.doc.review : t.unread)
            ? '<span class="tdot" data-tip="Changed since you last read it"></span>'
            : '';
        // A pinned tab wears the thumbtack where the close button was; a click on it unpins
        // it. Ctrl+W, the menu's Close, and a middle click still close it.
        const end = t.pinned
          ? `<span class="ttack" data-unpin="${t.id}" data-tip="Pinned. Click to unpin">${svg('i-tack', 'i tack')}</span>`
          : `<span class="x" data-close="${t.id}" data-tip="Close (Ctrl+W)">${svg('i-x')}</span>`;
        return `<div class="tab${on ? ' on' : ''}${t.pinned ? ' pinned' : ''}" data-id="${t.id}" data-tip="${esc(t.path)}"><span class="ftile ${tileFor(t.path)}">${svg('i-file')}</span><span class="nm">${esc(name)}</span>${dot}${end}</div>`;
      })
      .join('') + `<button class="tab-add" id="b-tab-open" data-tip="Open a file in a new tab (Ctrl+O)">${svg('i-plus')}</button>`;
  strip.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---- The session: the open tabs and their places, in %LOCALAPPDATA%\Visor\session.json
interface SavedTab { path: string; top: number; pinned?: boolean }
interface Session { tabs: SavedTab[]; active: number }

let saveTimer = 0;
/** Saves the session soon; `now` saves at once (before the window closes). `activeTop` is the shown tab's scroll. */
export function saveSession(activeTop: () => number, now = false): Promise<unknown> {
  clearTimeout(saveTimer);
  const write = () => {
    const session: Session = {
      tabs: tabs.map((t) => ({ path: t.path, top: Math.round(t === state.shown ? activeTop() : t.top), ...(t.pinned ? { pinned: true } : {}) })),
      active: Math.max(0, state.active ? tabs.indexOf(state.active) : 0),
    };
    return invoke('save_session', { session }).catch(() => {});
  };
  if (now) return write();
  saveTimer = window.setTimeout(write, 300);
  return Promise.resolve();
}

export async function loadSession(): Promise<Session> {
  try {
    return await invoke<Session>('load_session');
  } catch {
    return { tabs: [], active: 0 };
  }
}

let watched = '';
/** Tells the app which files to watch: every open tab's, once each, with the size and time of the copy shown. */
export function syncWatch() {
  const files: { path: string; bytes: number | null; modified: number | null }[] = [];
  for (const t of tabs) {
    if (files.some((f) => samePath(f.path, t.path))) continue;
    files.push({ path: t.path, bytes: t.doc?.bytes ?? null, modified: t.doc?.modified ?? null });
  }
  const key = files.map((f) => f.path.toLowerCase()).join('|');
  if (key === watched) return;
  watched = key;
  // A folder that could not be watched is tried again with the next change to the tabs.
  invoke('watch', { files }).catch(() => (watched = ''));
}
