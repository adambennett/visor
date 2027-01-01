// The formatting toolbar: a pill pinned over the top of the page while editing, in the title bar's look. It
// floats over the page, so nothing on the page moves or changes when it shows. Its buttons keep
// the caret in the page (their mousedown does not take the focus), light up from the caret (bold, a heading's level, a
// list), and say their keys in their tooltips.
import { $ } from './dom.js';
import { editing } from './edit.js';
import { canRedo, canUndo, insert, lit, redo, setBlock, toggleCode, toggleList, toggleQuote, undo } from './editops.js';
import { closeMenu, menuUnder, openMenu } from './menu.js';
import { openSpellMenu } from './spell.js';
import { format } from './typing.js';

const docEl = $('doc');
const bar = $('etb');
const BLOCKS: [string, string, string][] = [
  ['p', 'Paragraph', 'Ctrl+Alt+0'],
  ...[1, 2, 3, 4, 5, 6].map((n): [string, string, string] => [`h${n}`, `Heading ${n}`, `Ctrl+Alt+${n}`]),
];
const OTHER: Record<string, string> = { li: 'List item', cell: 'Table cell', code: 'Code block' };

/** The caret as it was when a toolbar control was pressed (a menu takes the focus while it is open). */
let saved: Range | null = null;
function keep() {
  const sel = getSelection();
  if (sel?.rangeCount && docEl.contains(sel.anchorNode)) saved = sel.getRangeAt(0).cloneRange();
}
function back() {
  docEl.focus({ preventScroll: true });
  if (!saved || !docEl.contains(saved.startContainer)) return;
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(saved);
}

const ACTS: Record<string, () => void> = {
  bold: () => format('bold'),
  italic: () => format('italic'),
  strike: () => format('strike'),
  code: () => format('code'),
  link: () => format('link'),
  bullet: () => toggleList('bullet'),
  ordered: () => toggleList('ordered'),
  task: () => toggleList('task'),
  quote: () => toggleQuote(),
  'code-block': () => toggleCode(),
  table: () => insert('table'),
  rule: () => insert('rule'),
  undo: () => void undo(),
  redo: () => void redo(),
};

function openBlocks(btn: HTMLButtonElement, keyboard: boolean) {
  keep();
  const now = lit().block;
  openMenu({
    id: 'tb-block-menu',
    under: btn,
    role: 'listbox',
    label: 'Block style',
    activate: keyboard,
    items: BLOCKS.map(([id, label, keys]) => ({ id, label, shortcut: keys, checked: now === id })),
    onPick: (id) => {
      back();
      setBlock(id === 'p' ? 0 : Number(id[1]));
    },
  });
}

/** Lights the buttons from the caret, and greys out what does not apply there. */
function syncToolbar() {
  if (!editing()) return;
  const l = lit();
  const on = (id: string, v: boolean) => bar.querySelector(`[data-tb="${id}"]`)?.classList.toggle('on', v);
  const off = (id: string, v: boolean) => {
    const b = bar.querySelector<HTMLButtonElement>(`[data-tb="${id}"]`);
    if (b) b.disabled = v;
  };
  on('bold', l.bold);
  on('italic', l.italic);
  on('strike', l.strike);
  on('code', l.code);
  on('link', l.link);
  on('bullet', l.list === 'bullet');
  on('ordered', l.list === 'ordered');
  on('task', l.list === 'task');
  on('quote', l.quote);
  on('code-block', l.codeBlock);
  on('table', l.table);
  const inline = !l.block || l.block === 'code';
  for (const id of ['bold', 'italic', 'strike', 'code', 'link']) off(id, inline);
  for (const id of ['bullet', 'ordered', 'task']) off(id, !l.block || l.block === 'cell' || l.block === 'code');
  off('quote', !l.block);
  off('code-block', !l.block || l.block === 'cell' || l.block === 'li');
  off('undo', !canUndo());
  off('redo', !canRedo());
  const dd = $<HTMLButtonElement>('tb-block');
  const name = BLOCKS.find(([id]) => id === l.block)?.[1] ?? (l.block ? OTHER[l.block] : 'Paragraph');
  dd.querySelector('.dd-v')!.textContent = name;
  dd.dataset.value = l.block ?? '';
  dd.disabled = !l.block || l.block === 'cell';
}

export function wireToolbar() {
  // A press keeps the caret (and the selection) in the page.
  bar.addEventListener('mousedown', (e) => {
    if (e.button === 0) e.preventDefault();
  });
  bar.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b || b.disabled || !editing()) return;
    if (b.id === 'tb-block') {
      if (menuUnder(b)) closeMenu(true);
      else openBlocks(b, e.detail === 0);
      return;
    }
    if (b.id === 'tb-spell') return openSpellMenu(b, e.detail === 0);
    const act = ACTS[b.dataset.tb ?? ''];
    if (!act) return;
    docEl.focus({ preventScroll: true });
    act();
    syncToolbar();
  });
  bar.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('selectionchange', () => editing() && syncToolbar());
  docEl.addEventListener('input', () => syncToolbar());
  // Bold or italic pressed with nothing selected (the toolbar or Ctrl+B, Ctrl+I): lit at once.
  document.addEventListener('visor-armed', () => syncToolbar());
}
