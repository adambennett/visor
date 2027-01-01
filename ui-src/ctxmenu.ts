// The right-click menus, all in the shared menu (menu.ts): the page while editing (editops.ts editMenu) and while
// reading, a tab, the side panel, a Files row and the folder over them, an Outline heading, and a text box. The
// browser's own menu never shows; a right-click anywhere else does nothing. The wording is the usual one for
// tabs ("Close other tabs", "Close tabs to the left", "Copy path").
import { invoke } from './bridge.js';
import { copySection, copySelectionOrFile } from './copy.js';
import { toast } from './dom.js';
import { editing, editingTab, finishEdit, kindOf } from './edit.js';
import { editAt, editMenu, offsetAtPoint } from './editops.js';
import { filesDir, goFolder, redrawFiles, refreshFiles } from './files.js';
import { baseName, samePath } from './format.js';
import { closeMenu, openMenu } from './menu.js';
import {
  activate, closeTab, current, docEl, headingAt, markRead, openFile, pinTab, reopenClosed, scrollToHeading,
} from './reader.js';
import { renaming, startRename } from './rename.js';
import { spellAt, wordMenu } from './spell.js';
import { isPinned, pin, unpin } from './start.js';
import { closed, renderTabs, state, type Tab, tabById, tabs } from './tabs.js';

const at = (e: MouseEvent) => ({ x: e.clientX, y: e.clientY });
const reveal = (path: string) => invoke('reveal', { path }).catch((err) => toast(String(err)));
async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch (err) {
    toast(`Could not copy: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** `to` from the folder `from`, with forward slashes ("notes/plan.md", "../plan.md"); Windows paths, any case. */
function relativePath(from: string, to: string): string {
  const a = from.split(/[\\/]+/).filter(Boolean);
  const b = to.split(/[\\/]+/).filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i].toLowerCase() === b[i].toLowerCase()) i++;
  // Another drive: there is no relative path, so the whole one.
  if (i === 0) return to.replace(/\\/g, '/');
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

// ---- The page while reading
function sectionHeading(target: Node): HTMLElement | null {
  let top: Node | null = target;
  while (top && top.parentNode !== docEl) top = top.parentNode;
  for (let n: Node | null = top; n; n = n.previousSibling) {
    if (n instanceof HTMLElement && /^H[1-6]$/.test(n.tagName)) return n;
  }
  return null;
}
/** The block under a point, as editing will know it (its data-sourcepos), for Edit here. */
function blockAt(target: Element): HTMLElement | null {
  for (let el: Element | null = target; el && el !== docEl; el = el.parentElement) {
    if (kindOf(el) && el.hasAttribute('data-sourcepos')) return el as HTMLElement;
  }
  return null;
}
function readMenu(e: MouseEvent) {
  const sel = getSelection();
  const picked = !!sel && !sel.isCollapsed && sel.rangeCount > 0 && docEl.contains(sel.getRangeAt(0).commonAncestorContainer);
  const target = e.target as Element;
  const h = picked ? null : sectionHeading(target);
  const block = blockAt(target);
  const offset = block ? offsetAtPoint(block, e.clientX, e.clientY) : 0;
  const sp = block?.getAttribute('data-sourcepos') ?? null;
  openMenu({
    id: 'ctx-menu',
    at: at(e),
    label: 'Page',
    items: [
      {
        id: 'copy', label: picked ? 'Copy' : h ? 'Copy section' : 'Copy file', icon: 'i-copy', shortcut: picked || !h ? 'Ctrl+Shift+C' : undefined,
        tip: picked ? 'The selection, with clean formatting' : h ? `The section under "${(h.textContent || '').trim()}"` : 'The whole file',
      },
      'separator',
      { id: 'edit', label: 'Edit here', icon: 'i-pencil', shortcut: 'Ctrl+E', tip: 'Starts editing with the caret where you clicked' },
    ],
    onPick: (id) => {
      if (id === 'copy') void (picked || !h ? copySelectionOrFile() : copySection(h, false));
      else if (id === 'edit') void editAt(sp, offset);
    },
  });
}

// ---- A tab
/** Closes `list`, keeping `keep` on the page. The tab being edited is saved first (a failed save stops it all). */
async function closeMany(list: Tab[], keep: Tab | null) {
  if (!list.length) return;
  const ed = editingTab();
  if (ed && list.includes(ed) && !(await finishEdit(false))) return;
  if (keep && state.active && list.includes(state.active)) await activate(keep);
  const active = state.active;
  for (const t of list) if (t !== active) closeTab(t);
  if (active && list.includes(active)) closeTab(active);
}
function tabMenu(e: MouseEvent, el: HTMLElement) {
  const t = tabById(Number(el.dataset.id));
  if (!t) return;
  // The bulk closes leave pinned tabs open (as a browser's do); Close, Ctrl+W, and a middle click still close one.
  const loose = (list: Tab[]) => list.filter((x) => !x.pinned);
  const others = () => loose(tabs.filter((x) => x !== t));
  const left = () => loose(tabs.slice(0, Math.max(0, tabs.indexOf(t))));
  const right = () => { const now = tabs.indexOf(t); return now < 0 ? [] : loose(tabs.slice(now + 1)); };
  openMenu({
    id: 'ctx-menu',
    at: at(e),
    label: 'Tab',
    items: [
      // The thumbtack: red on Unpin (red means pinned), in the menu's own color on Pin (reader.css).
      t.pinned
        ? { id: 'unpin', label: 'Unpin tab', icon: 'i-tack' }
        : { id: 'pin', label: 'Pin tab', icon: 'i-tack', tip: 'Keeps it at the left, open when you close the others' },
      'separator',
      { id: 'close', label: 'Close', icon: 'i-x', shortcut: t === state.active ? 'Ctrl+W' : undefined },
      { id: 'others', label: 'Close other tabs', disabled: others().length === 0 },
      { id: 'left', label: 'Close tabs to the left', disabled: left().length === 0 },
      { id: 'right', label: 'Close tabs to the right', disabled: right().length === 0 },
      { id: 'all', label: 'Close all tabs', disabled: loose(tabs).length === 0 },
      'separator',
      { id: 'reopen', label: 'Reopen closed tab', icon: 'i-back', shortcut: 'Ctrl+Shift+T', disabled: closed.length === 0 },
      'separator',
      { id: 'rename', label: 'Rename…', icon: 'i-pencil', tip: 'Renames the file on disk' },
      { id: 'copy-path', label: 'Copy path', icon: 'i-copy' },
      { id: 'reveal', label: 'Show in Explorer', icon: 'i-explorer' },
    ],
    onPick: (id) => {
      if (id === 'pin' || id === 'unpin') pinTab(t, id === 'pin');
      else if (id === 'close') closeTab(t);
      else if (id === 'others') void closeMany(others(), t);
      else if (id === 'left') void closeMany(left(), t);
      else if (id === 'right') void closeMany(right(), t);
      else if (id === 'all') void closeMany(loose(tabs), tabs.find((x) => x.pinned) ?? null);
      else if (id === 'reopen') void reopenClosed();
      else if (id === 'copy-path') void copyText(t.path, 'Path copied');
      else if (id === 'reveal') void reveal(t.path);
      else if (id === 'rename') {
        const nm = document.querySelector<HTMLElement>(`#tabs .tab[data-id="${t.id}"] .nm`);
        if (nm) startRename(nm, t.path, renderTabs);
      }
    },
  });
}

// ---- The side panel: Files, its folder, the Outline, and the panel itself
function fileMenu(e: MouseEvent, row: HTMLElement, hideRail: () => void) {
  const path = row.dataset.path;
  const dir = row.dataset.dir;
  if (dir) {
    openMenu({
      id: 'ctx-menu',
      at: at(e),
      label: 'Folder',
      items: [
        { id: 'open', label: 'Open', icon: 'i-folder' },
        { id: 'copy-path', label: 'Copy path', icon: 'i-copy' },
        { id: 'reveal', label: 'Show in Explorer', icon: 'i-explorer' },
      ],
      onPick: (id) => {
        if (id === 'open') goFolder(dir);
        else if (id === 'copy-path') void copyText(dir, 'Path copied');
        else if (id === 'reveal') void invoke('open_path', { path: dir }).catch((err) => toast(String(err)));
      },
    });
    return;
  }
  if (!path) return railMenu(e, hideRail);
  const other = !!row.dataset.other;
  const dot = !!row.querySelector('.cdot');
  const home = current()?.dir ?? filesDir();
  openMenu({
    id: 'ctx-menu',
    at: at(e),
    label: 'File',
    items: [
      { id: 'open', label: 'Open', icon: 'i-file', tip: other ? 'Opens it in its own app' : undefined },
      { id: 'tab', label: 'Open in new tab', icon: 'i-tab-new', shortcut: 'Ctrl+Shift+click', hidden: other },
      'separator',
      { id: 'rename', label: 'Rename…', icon: 'i-pencil', tip: 'Renames the file on disk' },
      { id: 'copy-path', label: 'Copy path', icon: 'i-copy' },
      { id: 'copy-rel', label: 'Copy relative path', icon: 'i-copy', disabled: !home, tip: "From the open file's folder" },
      { id: 'reveal', label: 'Show in Explorer', icon: 'i-explorer' },
      'separator',
      { id: 'read', label: 'Mark as read', icon: 'i-check', hidden: !dot || other },
    ],
    onPick: (id) => {
      if (id === 'open') {
        if (other) void invoke('open_path', { path }).catch((err) => toast(String(err)));
        else void openFile(path, 'here');
      } else if (id === 'tab') void openFile(path, 'front');
      else if (id === 'rename') {
        const nm = document.querySelector<HTMLElement>(`#files .fl-item[data-path="${CSS.escape(path)}"] .nm`);
        if (nm) startRename(nm, path, () => redrawFiles());
      } else if (id === 'copy-path') void copyText(path, 'Path copied');
      else if (id === 'copy-rel' && home) void copyText(relativePath(home, path), 'Relative path copied');
      else if (id === 'reveal') void reveal(path);
      else if (id === 'read') void markFileRead(path);
    },
  });
}
/** Files' Mark as read: the file on the page goes through the page's own (its marks clear, while editing too);
 * another is read from disk. */
async function markFileRead(path: string) {
  const d = current();
  if (d && samePath(d.path, path)) return markRead().then(refreshFiles);
  try {
    await invoke<number>('mark_read_file', { path });
  } catch (err) {
    return toast(String(err));
  }
  // A tab holding it is read again when it shows (its marks were against the old copy).
  for (const t of tabs) {
    if (!samePath(t.path, path)) continue;
    t.unread = false;
    if (t !== state.shown) t.stale = t.stale || !!t.doc?.review;
    if (t.doc && t !== state.shown) t.doc = { ...t.doc, review: null };
  }
  renderTabs();
  refreshFiles();
  toast(`Marked ${baseName(path)} as read`);
}
function folderMenu(e: MouseEvent, hideRail: () => void) {
  const dir = filesDir();
  if (!dir) return railMenu(e, hideRail);
  const pinned = isPinned(dir);
  openMenu({
    id: 'ctx-menu',
    at: at(e),
    label: 'Folder',
    items: [
      { id: 'reveal', label: 'Show in Explorer', icon: 'i-explorer' },
      { id: 'pin', label: pinned ? 'Unpin folder' : 'Pin folder', icon: 'i-pin', tip: 'On the start screen' },
      { id: 'refresh', label: 'Refresh', icon: 'i-refresh', tip: 'Reads the folder again' },
      'separator',
      { id: 'hide', label: 'Hide side panel', icon: 'i-panel-close', shortcut: 'Ctrl+B' },
    ],
    onPick: (id) => {
      if (id === 'reveal') void invoke('open_path', { path: dir }).catch((err) => toast(String(err)));
      else if (id === 'pin') {
        if (pinned) unpin(dir);
        else pin(dir);
        redrawFiles();
      } else if (id === 'refresh') refreshFiles();
      else if (id === 'hide') hideRail();
    },
  });
}
function outlineMenu(e: MouseEvent, item: HTMLElement) {
  const i = Number(item.dataset.i);
  const h = headingAt(i);
  const d = current();
  if (!h || !d) return;
  openMenu({
    id: 'ctx-menu',
    at: at(e),
    label: 'Heading',
    items: [
      { id: 'go', label: 'Go to', icon: 'i-right' },
      { id: 'copy', label: 'Copy section', icon: 'i-copy', tip: 'What is under the heading (Shift+click the copy button beside it for the heading too)' },
      { id: 'link', label: 'Copy link to heading', icon: 'i-link', disabled: !h.id, tip: h.id ? `${d.name}#${h.id}` : undefined },
      'separator',
      { id: 'edit', label: 'Edit heading', icon: 'i-pencil' },
    ],
    onPick: (id) => {
      if (id === 'go') scrollToHeading(i);
      else if (id === 'copy') void copySection(h, false);
      else if (id === 'link') void copyText(`${d.name}#${h.id}`, 'Link copied');
      else if (id === 'edit') {
        const sp = h.getAttribute('data-sourcepos');
        scrollToHeading(i);
        void editAt(sp, Number.MAX_SAFE_INTEGER);
      }
    },
  });
}
function railMenu(e: MouseEvent, hideRail: () => void) {
  openMenu({
    id: 'ctx-menu',
    at: at(e),
    label: 'Side panel',
    items: [{ id: 'hide', label: 'Hide side panel', icon: 'i-panel-close', shortcut: 'Ctrl+B' }],
    onPick: () => hideRail(),
  });
}

// ---- A text box (the Outline's filter, Find, Quick open, Settings)
function inputMenu(e: MouseEvent, box: HTMLInputElement) {
  box.focus();
  const none = box.selectionStart === box.selectionEnd;
  openMenu({
    id: 'ctx-menu',
    at: at(e),
    label: 'Text',
    items: [
      { id: 'cut', label: 'Cut', icon: 'i-scissors', shortcut: 'Ctrl+X', disabled: none || box.readOnly },
      { id: 'copy', label: 'Copy', icon: 'i-copy', shortcut: 'Ctrl+C', disabled: none },
      { id: 'paste', label: 'Paste', icon: 'i-paste', shortcut: 'Ctrl+V', disabled: box.readOnly },
      'separator',
      { id: 'all', label: 'Select all', shortcut: 'Ctrl+A', disabled: !box.value },
    ],
    onPick: async (id) => {
      box.focus();
      if (id === 'cut' || id === 'copy') document.execCommand(id);
      else if (id === 'all') box.select();
      else if (id === 'paste') {
        const text = await invoke<string>('clipboard_text').catch(() => '');
        if (text) document.execCommand('insertText', false, text.replace(/\r?\n/g, ' '));
      }
    },
  });
}

/** One handler for every right-click in the window. `hideRail` is Ctrl+B's. */
export function wireContextMenus(hideRail: () => void) {
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const target = e.target as HTMLElement;
    if (target.closest('.vmenu, .etb') || renaming()) return;
    const box = target.closest<HTMLInputElement>('input');
    if (box) {
      // The link box closes when it loses focus, which a menu would take: it has no menu (Ctrl+V still pastes).
      if (box.id === 'lp-in') return;
      if (box.type === 'text' || box.type === 'search' || !box.type) inputMenu(e, box);
      return;
    }
    if (docEl.contains(target)) {
      // A word with a red line: its suggestions first, then the usual menu one step away.
      const word = spellAt(e.clientX, e.clientY);
      if (word) return void wordMenu(e, word, () => (editing() ? editMenu(e) : current() && readMenu(e)));
      if (editing()) editMenu(e);
      else if (current()) readMenu(e);
      return;
    }
    const tab = target.closest<HTMLElement>('#tabs .tab');
    if (tab) return tabMenu(e, tab);
    if (target.closest('.rail')) {
      const row = target.closest<HTMLElement>('#files .fl-item');
      if (row) return fileMenu(e, row, hideRail);
      if (target.closest('#fl-head')) return folderMenu(e, hideRail);
      const item = target.closest<HTMLElement>('#outline .ol-item');
      if (item) return outlineMenu(e, item);
      return railMenu(e, hideRail);
    }
    closeMenu();
  });
}
