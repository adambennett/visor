// Rename: a tab's name, or a Files row's, becomes a box to type the file's new name in. Enter renames the file on
// disk, Esc leaves it as it was, and clicking away renames it too. A name that is taken, empty, or one Windows refuses
// is refused with a toast (after Enter the box stays, to fix it). The extension stays unless you type one. A file
// being edited is saved first. The tab, its back and forward, the recent list, the last-read copy, the watcher and the
// remembered place all follow the new path (reader.ts renamed, and Rust's rename_file).
import { invoke } from './bridge.js';
import { toast } from './dom.js';
import { editingTab, finishEdit } from './edit.js';
import { baseName, samePath } from './format.js';
import { renamed } from './reader.js';

/** What counts as typing an extension: the Markdown ones and plain text. Anything else after a dot ("Plan v1.2") is
 * part of the name, and the file keeps its own extension. */
const EXT = /\.(md|markdown|mdown|mkd|mkdn|mdwn|mdx|txt|text)$/i;

export const renaming = () => !!document.querySelector('.rn-in');

/** The name a typed one becomes: the file's extension added unless one was typed. */
function withExtension(typed: string, old: string): string {
  const dot = old.lastIndexOf('.');
  const ext = dot > 0 ? old.slice(dot) : '';
  if (!ext || EXT.test(typed) || typed.toLowerCase().endsWith(ext.toLowerCase())) return typed;
  return typed + ext;
}

/** Turns `nm` (the element showing the name) into the box. `redraw` draws the strip or the list again afterward. */
export function startRename(nm: HTMLElement, path: string, redraw: () => void) {
  if (renaming()) return;
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  const input = document.createElement('input');
  input.className = 'rn-in';
  input.value = name;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', `New name for ${name}`);
  const old = Array.from(nm.childNodes);
  nm.replaceChildren(input);
  const pickStem = () => input.setSelectionRange(0, dot > 0 ? dot : name.length);
  input.focus();
  pickStem();

  let busy = false;
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    input.remove();
    nm.replaceChildren(...old);
    redraw();
  };
  const commit = async (stay: boolean) => {
    if (busy || over) return;
    const typed = input.value.trim();
    if (!typed || typed === name) {
      if (!typed && stay) {
        toast('A file needs a name');
        return;
      }
      return end();
    }
    const next = withExtension(typed, name);
    busy = true;
    try {
      // The file being edited is saved first (a save that fails leaves the name as it was; the bar says why).
      const t = editingTab();
      if (t && samePath(t.path, path) && !(await finishEdit(true))) return end();
      const to = await invoke<string>('rename_file', { path, name: next });
      end();
      if (to !== path) {
        renamed(path, to);
        toast(`Renamed to ${baseName(to)}`);
      }
    } catch (err) {
      toast(String(err));
      // After Enter the box stays to fix the name; a click away gives up.
      if (stay && !over) {
        input.focus();
        pickStem();
      } else end();
    } finally {
      busy = false;
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      end();
    }
  });
  input.addEventListener('blur', () => {
    // The window losing the focus (Alt+Tab) is not a click away: the box waits.
    if (!busy && document.hasFocus()) void commit(false);
  });
  // Clicks in the box stay in it: they do not switch tabs, drag one, or open the row.
  for (const ev of ['pointerdown', 'mousedown', 'click', 'dblclick', 'auxclick']) input.addEventListener(ev, (e) => e.stopPropagation());
}
