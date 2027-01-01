// Editing's block and table commands: the toolbar, the keys, and the right-click menu while editing all come
// here. Each finds the block the caret is in, asks blocks.ts for the edits to the source, and has edit.ts save them and
// draw the page again from the file (rewrite); then the caret goes back where it belongs. These changes have an undo
// of their own: Ctrl+Z takes one back when the page is just as the change left it, and otherwise undoes typing as the
// editor always has. Enter and Tab in a table cell are here too.
import * as B from './blocks.js';
import { invoke } from './bridge.js';
import { $, toast } from './dom.js';
import {
  contentOf, editing, editSrc, kindOf, pageBody, rangeOf, rewrite, shapeOf, startEdit, unitOf, units,
} from './edit.js';
import { codeText, isNestedBlock, type JEdit, type Shape, Src } from './mdwrite.js';
import { type MenuEntry, openMenu } from './menu.js';
import { state } from './tabs.js';
import { caretAt, format, pastePlain, sameUnit } from './typing.js';

const docEl = $('doc');

// ---- Where the caret is
export interface Here { el: HTMLElement; kind: NonNullable<ReturnType<typeof kindOf>> }
export function here(): Here | null {
  const sel = getSelection();
  const el = sel?.rangeCount ? unitOf(sel.anchorNode) : null;
  const kind = el ? kindOf(el) : null;
  return el && kind ? { el, kind } : null;
}
const textRoot = (el: HTMLElement) => (el.tagName === 'LI' ? contentOf(el) : el);

/** The text nodes a reader sees in a block (not Visor's decoration, not a list nested in an item). */
function texts(root: HTMLElement): Text[] {
  const out: Text[] = [];
  const walk = (n: Node) => {
    for (const k of Array.from(n.childNodes)) {
      if (k.nodeType === 3) out.push(k as Text);
      else if (k instanceof HTMLElement && k.getAttribute('contenteditable') !== 'false' && !isNestedBlock(k)) walk(k);
    }
  };
  walk(root);
  return out;
}
/** How many characters of a block's text are before the caret. */
function caretOffset(el: HTMLElement): number | 'end' {
  const sel = getSelection();
  if (!sel?.rangeCount) return 'end';
  const at = sel.getRangeAt(0);
  let n = 0;
  for (const t of texts(textRoot(el))) {
    if (t === at.startContainer) return n + at.startOffset;
    const r = document.createRange();
    r.selectNode(t);
    if (r.comparePoint(at.startContainer, at.startOffset) < 0) return n;
    n += t.length;
  }
  return 'end';
}
function caretInText(el: HTMLElement, offset: number | 'end') {
  if (offset === 'end') return caretAt(el, true);
  let left = offset;
  for (const t of texts(textRoot(el))) {
    if (left <= t.length) {
      const r = document.createRange();
      r.setStart(t, left);
      r.collapse(true);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
    left -= t.length;
  }
  caretAt(el, true);
}

/** The block whose source range holds `at` (the smallest), else the first after it, else the last one. */
function unitAt(at: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let size = Infinity;
  let after: HTMLElement | null = null;
  let last: HTMLElement | null = null;
  for (const u of units()) {
    const r = rangeOf(u.el);
    if (!r) continue;
    last = u.el;
    if (r[0] <= at && at <= r[1] && r[1] - r[0] < size) {
      best = u.el;
      size = r[1] - r[0];
    }
    if (!after && r[0] >= at) after = u.el;
  }
  return best ?? after ?? last;
}
function tableAt(at: number): HTMLTableElement | null {
  for (const t of Array.from(docEl.querySelectorAll('table'))) {
    const r = rangeOf(t);
    if (r && r[0] <= at && at < r[1]) return t;
  }
  return null;
}

/** Puts the caret where an operation says, in the page drawn again. */
function place(c: B.Caret | null) {
  docEl.focus({ preventScroll: true });
  if (!c) return;
  let el: HTMLElement | null = null;
  if (c.kind === 'cell') {
    const t = tableAt(c.table);
    const row = t?.rows[Math.max(0, Math.min(c.row, t.rows.length - 1))];
    el = (row?.cells[Math.max(0, Math.min(c.col, row.cells.length - 1))] as HTMLElement | undefined) ?? null;
    if (el) caretAt(el, true);
  } else {
    el = unitAt(c.at);
    if (!el) return;
    if (c.kind === 'select') {
      const t = texts(textRoot(el)).find((x) => x.data.includes(c.text));
      if (t) {
        const r = document.createRange();
        r.setStart(t, t.data.indexOf(c.text));
        r.setEnd(t, t.data.indexOf(c.text) + c.text.length);
        const sel = getSelection()!;
        sel.removeAllRanges();
        sel.addRange(r);
      } else caretAt(el, true);
    } else caretInText(el, c.offset);
  }
  // Into view, below the toolbar.
  const node = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0) : null;
  const rect = node?.getBoundingClientRect();
  const sc = $('scroller');
  const box = sc.getBoundingClientRect();
  if (rect && (rect.top < box.top + 60 || rect.bottom > box.bottom - 20)) sc.scrollTop += rect.top - box.top - box.height / 3;
}

/** Where the caret is now, as a place in the body as last saved (for an undo to come back to). */
function caretHere(): B.Caret | null {
  const h = here();
  if (!h) return null;
  if (h.kind === 'cell') {
    const c = cellOf(h.el);
    if (c) return { kind: 'cell', table: c.range[0], row: c.row, col: c.col };
  }
  const r = rangeOf(h.el);
  return r ? { kind: 'text', at: r[0], offset: caretOffset(h.el) } : null;
}

// ---- Running an operation, and its undo
interface Step { before: string; after: string; caretBefore: B.Caret | null; caretAfter: B.Caret | null; path: string }
const undoSteps: Step[] = [];
const redoSteps: Step[] = [];
let busy = false;

async function apply(make: (src: Src) => B.Op | string | null): Promise<boolean> {
  if (!editing() || busy) return false;
  busy = true;
  let op: B.Op | null = null;
  let caretBefore: B.Caret | null = null;
  try {
    const res = await rewrite((src) => {
      caretBefore = caretHere();
      const made = make(src);
      if (made == null || typeof made === 'string') return made;
      op = made;
      return made.edits;
    });
    if (!res || !op) return false;
    const done = op as B.Op;
    place(done.caret);
    undoSteps.push({ before: res.before, after: res.after, caretBefore, caretAfter: done.caret, path: state.shown?.path ?? '' });
    if (undoSteps.length > 100) undoSteps.shift();
    redoSteps.length = 0;
    return true;
  } finally {
    busy = false;
  }
}

/** The one edit that turns `from` into `to` (the changed middle). */
function diff(from: string, to: string): JEdit[] {
  if (from === to) return [];
  let p = 0;
  while (p < from.length && p < to.length && from[p] === to[p]) p++;
  let s = 0;
  while (s < from.length - p && s < to.length - p && from[from.length - 1 - s] === to[to.length - 1 - s]) s++;
  return [{ a: p, b: from.length - s, text: to.slice(p, to.length - s) }];
}

/** Ctrl+Z: a block or table change is taken back when the page is just as it left it; else the editor's own undo. */
export async function undo() {
  const top = undoSteps[undoSteps.length - 1];
  if (top && top.path === state.shown?.path && !busy && pageBody() === top.after) {
    busy = true;
    try {
      if (await rewrite((src) => diff(src.body, top.before))) {
        undoSteps.pop();
        redoSteps.push(top);
        place(top.caretBefore);
      }
    } finally {
      busy = false;
    }
    return;
  }
  document.execCommand('undo');
}
export async function redo() {
  const top = redoSteps[redoSteps.length - 1];
  if (top && top.path === state.shown?.path && !busy && pageBody() === top.before) {
    busy = true;
    try {
      if (await rewrite((src) => diff(src.body, top.after))) {
        redoSteps.pop();
        undoSteps.push(top);
        place(top.caretAfter);
      }
    } finally {
      busy = false;
    }
    return;
  }
  document.execCommand('redo');
}
export const canUndo = () => document.queryCommandEnabled('undo') || (undoSteps.length > 0 && undoSteps[undoSteps.length - 1].path === state.shown?.path);
export const canRedo = () => document.queryCommandEnabled('redo') || (redoSteps.length > 0 && redoSteps[redoSteps.length - 1].path === state.shown?.path);

// ---- Lists
const listKindOf = (list: Element): B.ListKind => (list.tagName === 'OL' ? 'ordered' : list.querySelector(':scope > li.task') ? 'task' : 'bullet');
const itemsOf = (list: Element) => Array.from(list.children).filter((c): c is HTMLElement => c.tagName === 'LI');
const shapeLi = (li: HTMLElement) => shapeOf(li, 'li');
/** Items that hold paragraphs (a loose list): their text is not one block. */
const loose = (list: Element) => itemsOf(list).some((li) => contentOf(li).querySelector(':scope > p'));

function listShape(list: HTMLElement): B.ListShape | null {
  const range = rangeOf(list);
  const items = itemsOf(list).map(shapeLi);
  if (!range || items.some((x) => !x?.item)) return null;
  return { range, items: items as Shape[] };
}
/** A list of `kind` just before or after a block, to join. */
function beside(el: HTMLElement, kind: B.ListKind, dir: -1 | 1): B.Beside | null {
  const sib = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
  if (!sib || !/^(UL|OL)$/.test(sib.tagName) || listKindOf(sib) !== kind) return null;
  const items = itemsOf(sib);
  const near = items[dir < 0 ? items.length - 1 : 0];
  const range = rangeOf(sib);
  const sh = near && shapeLi(near);
  return range && sh?.item ? { range, tight: !loose(sib), item: sh.item } : null;
}

/** The block style (paragraph, heading 1 to 6) of the caret's block; a list item becomes a paragraph or heading. */
export function setBlock(level: number) {
  const h = here();
  if (!h) return;
  const offset = caretOffset(h.el);
  if (h.kind === 'p' || h.kind === 'h') {
    const now = h.kind === 'h' ? Number(h.el.tagName[1]) : 0;
    if (now === level) return;
    return void apply((src) => {
      const sh = shapeOf(h.el, h.kind);
      return sh ? B.setHeading(src, sh, level, offset) : 'This block cannot be changed here';
    });
  }
  if (h.kind === 'li') return void itemOut(h.el, level, offset);
  if (h.kind === 'code' && level === 0) return toggleCode();
  toast(h.kind === 'cell' ? 'A table cell keeps its style' : 'A code block cannot be a heading');
}

function itemOut(li: HTMLElement, level: number, offset: number | 'end') {
  const list = li.parentElement!;
  if (loose(list)) return toast("This list's items hold paragraphs: change it in another editor");
  if (Array.from(contentOf(li).children).some(isNestedBlock)) return toast('This item has a list inside it: it stays an item');
  return apply((src) => {
    const ls = listShape(list);
    return ls ? B.itemToBlock(src, ls, itemsOf(list).indexOf(li), level, offset) : 'This list cannot be changed here';
  });
}

/** Bulleted, numbered, or task list: on (a paragraph or heading becomes an item), off (the item becomes a paragraph),
 * or the whole list made that kind. */
export function toggleList(kind: B.ListKind) {
  const h = here();
  if (!h) return;
  const offset = caretOffset(h.el);
  if (h.kind === 'li') {
    const list = h.el.parentElement!;
    if (listKindOf(list) === kind) return void itemOut(h.el, 0, offset);
    const index = itemsOf(list).indexOf(h.el);
    return void apply((src) => {
      const ls = listShape(list);
      return ls ? B.relist(src, ls, kind, index, offset) : 'This list cannot be changed here';
    });
  }
  if ((h.kind === 'p' || h.kind === 'h') && h.el.parentElement?.tagName !== 'LI') {
    return void apply((src) => {
      const sh = shapeOf(h.el, h.kind);
      return sh ? B.blockToItem(src, sh, kind, beside(h.el, kind, -1), beside(h.el, kind, 1), offset) : 'This block cannot be changed here';
    });
  }
  toast(h.kind === 'cell' ? 'A table cell cannot hold a list' : h.kind === 'code' ? 'A code block cannot be a list' : "This list's items hold paragraphs: change it in another editor");
}

/** Quote: the caret's block (its whole list, or table) goes into a quote, or the quote it is in comes out. */
export function toggleQuote() {
  const h = here();
  if (!h) return;
  const offset = caretOffset(h.el);
  const quote = h.el.closest('blockquote, .callout');
  return void apply((src) => {
    const start = rangeOf(h.el)?.[0];
    if (start == null) return 'This block cannot be changed here';
    if (quote && docEl.contains(quote)) {
      const r = rangeOf(quote);
      return r ? B.quoteOff(src, r, start, offset) : 'This quote cannot be changed here';
    }
    const target = h.kind === 'li' ? h.el.parentElement! : h.kind === 'cell' ? h.el.closest('table')! : h.el;
    const r = rangeOf(target);
    return r ? B.quoteOn(src, r, start, offset) : 'This block cannot be changed here';
  });
}

/** Code block: a paragraph or heading becomes one with its text, or a code block becomes paragraphs. */
export function toggleCode() {
  const h = here();
  if (!h) return;
  const offset = caretOffset(h.el);
  if (h.kind === 'code') {
    return void apply((src) => {
      const sh = shapeOf(h.el, 'code');
      return sh?.fence ? B.codeToBlocks(src, sh, codeText(h.el), offset) : 'This code block cannot be changed here';
    });
  }
  if (h.kind === 'p' || h.kind === 'h') {
    const text = texts(h.el).map((t) => t.data).join('').replace(/​/g, '').replace(/ /g, ' ').trim();
    return void apply((src) => {
      const sh = shapeOf(h.el, h.kind);
      return sh ? B.blockToCode(src, sh, text, offset) : 'This block cannot be changed here';
    });
  }
  toast('Only a paragraph or a heading becomes a code block');
}

/** A new block after the caret's block (the outermost one: after a whole list, table, or quote). */
export function insert(kind: B.NewBlock) {
  const h = here();
  let top: Element | null = h?.el ?? null;
  while (top && top.parentElement && top.parentElement !== docEl) top = top.parentElement;
  const nearOf = (el: Element | null | undefined) => {
    if (!el || !/^(UL|OL)$/.test(el.tagName)) return { item: null, kind: null };
    const items = itemsOf(el);
    return { items, kind: listKindOf(el) };
  };
  return void apply((src) => {
    const end = top ? rangeOf(top)?.[1] ?? null : null;
    const before = nearOf(top);
    const after = nearOf(top?.nextElementSibling);
    const lastBefore = before.items?.[before.items.length - 1];
    const firstAfter = after.items?.[0];
    return B.insertBlock(src, end, kind, {
      before: (lastBefore && shapeLi(lastBefore)?.item) ?? null,
      beforeKind: before.kind,
      after: (firstAfter && shapeLi(firstAfter)?.item) ?? null,
      afterKind: after.kind,
    });
  });
}

// ---- Tables
function cellOf(el: HTMLElement): { table: HTMLTableElement; range: [number, number]; row: number; col: number } | null {
  const td = el.closest<HTMLTableCellElement>('td, th');
  const tr = td?.parentElement as HTMLTableRowElement | null;
  const table = td?.closest('table');
  const range = table ? rangeOf(table) : null;
  if (!td || !tr || !table || !range) return null;
  return { table, range, row: tr.rowIndex, col: td.cellIndex };
}
export type TableAct = 'row-above' | 'row-below' | 'col-left' | 'col-right' | 'del-row' | 'del-col' | 'del-table';
function tableOp(act: TableAct) {
  const h = here();
  if (h?.kind !== 'cell') return;
  const c = cellOf(h.el);
  if (!c) return;
  return void apply((src) => {
    const now = cellOf(h.el);
    if (!now) return 'This table cannot be changed here';
    const { range, row, col } = now;
    switch (act) {
      case 'row-above': return B.insertRow(src, range, row, false, col);
      case 'row-below': return B.insertRow(src, range, row, true, col);
      case 'col-left': return B.insertCol(src, range, col, false, row);
      case 'col-right': return B.insertCol(src, range, col, true, row);
      case 'del-row': return B.deleteRow(src, range, row, col);
      case 'del-col': return B.deleteCol(src, range, col, row);
      case 'del-table': return B.deleteTable(src, range);
    }
  });
}

/** Tab and Shift+Tab: the next or previous cell; Tab in the last cell adds a row. */
function moveCell(el: HTMLElement, dir: 1 | -1) {
  const c = cellOf(el);
  if (!c) return;
  const cells = Array.from(c.table.rows).flatMap((r) => Array.from(r.cells)) as HTMLElement[];
  const i = cells.indexOf(el.closest('td, th') as HTMLElement);
  const next = cells[i + dir];
  if (next && next.isContentEditable) return caretAt(next, true);
  if (dir > 0 && !next) void apply((src) => {
    const now = cellOf(el);
    return now ? B.insertRow(src, now.range, now.row, true, 0) : null;
  });
}

// ---- Keys (before edit.ts's own: Enter and Tab in a cell, undo, and the toolbar's keys)
function onKey(e: KeyboardEvent) {
  if (!editing()) return;
  const stop = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  const h = here();
  const ctrl = e.ctrlKey && !e.metaKey;
  if (!ctrl && !e.altKey && h?.kind === 'cell' && sameUnit()) {
    if (e.key === 'Enter' && !e.shiftKey) {
      stop();
      return tableOp('row-below');
    }
    if (e.key === 'Tab') {
      stop();
      return moveCell(h.el, e.shiftKey ? -1 : 1);
    }
  }
  if (!ctrl) return;
  // AltGr reads as Ctrl+Alt on Windows: on many layouts it types characters (} ² ć @), which are not shortcuts.
  if (e.altKey && e.getModifierState('AltGraph')) return;
  const k = e.key.toLowerCase();
  const code = e.code;
  if (!e.altKey && !e.shiftKey && k === 'z') return stop(), void undo();
  if (!e.altKey && ((k === 'y' && !e.shiftKey) || (k === 'z' && e.shiftKey))) return stop(), void redo();
  if (e.altKey && !e.shiftKey) {
    const digit = code.match(/^Digit([0-6])$/);
    if (digit) return stop(), setBlock(Number(digit[1]));
    if (code === 'KeyC') return stop(), toggleCode();
    if (code === 'KeyT') return stop(), insert('table');
    if (code === 'KeyR') return stop(), insert('rule');
  }
  if (e.shiftKey && !e.altKey) {
    if (code === 'Digit8') return stop(), toggleList('bullet');
    if (code === 'Digit7') return stop(), toggleList('ordered');
    if (code === 'Digit9') return stop(), toggleList('task');
    if (code === 'Period') return stop(), toggleQuote();
  }
}

// ---- The right-click menu while editing: quick inserts, the clipboard, and a table's rows and columns
/** Puts the caret at a point, unless the point is inside the selection (a right-click on selected text keeps it). */
export function caretToPoint(x: number, y: number) {
  const sel = getSelection();
  if (sel && sel.rangeCount && !sel.isCollapsed) {
    for (const r of Array.from(sel.getRangeAt(0).getClientRects())) if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return;
  }
  const r = document.caretRangeFromPoint(x, y);
  if (!r || !docEl.contains(r.startContainer) || !unitOf(r.startContainer)) return;
  sel?.removeAllRanges();
  sel?.addRange(r);
}

export function editMenu(e: MouseEvent) {
  docEl.focus({ preventScroll: true });
  caretToPoint(e.clientX, e.clientY);
  const h = here();
  const sel = getSelection();
  const none = !sel || !sel.rangeCount || sel.isCollapsed;
  const cell = h?.kind === 'cell' ? cellOf(h.el) : null;
  const inCode = h?.kind === 'code';
  const items: MenuEntry[] = [
    { id: 'cut', label: 'Cut', icon: 'i-scissors', shortcut: 'Ctrl+X', disabled: none },
    { id: 'copy', label: 'Copy', icon: 'i-copy', shortcut: 'Ctrl+C', disabled: none },
    { id: 'paste', label: 'Paste', icon: 'i-paste', shortcut: 'Ctrl+V', disabled: !h, tip: 'Pastes as plain text' },
    'separator',
    { id: 'h-insert', label: 'Insert after this block', heading: true },
    { id: 'table', label: 'Table', icon: 'i-table', shortcut: 'Ctrl+Alt+T' },
    { id: 'code', label: 'Code block', icon: 'i-code-block' },
    { id: 'bullet', label: 'Bulleted list', icon: 'i-list' },
    { id: 'ordered', label: 'Numbered list', icon: 'i-list-ordered' },
    { id: 'task', label: 'Task list', icon: 'i-list-task' },
    { id: 'quote', label: 'Quote', icon: 'i-quote' },
    { id: 'rule', label: 'Horizontal rule', icon: 'i-rule', shortcut: 'Ctrl+Alt+R' },
    { id: 'link', label: 'Link', icon: 'i-link', shortcut: 'Ctrl+K', disabled: !h || inCode, tip: 'A link on the selected text (or the address as its text)' },
  ];
  if (cell) {
    const size = (() => {
      const src = editSrc();
      return src ? B.tableSize(src, cell.range) : { rows: 2, cols: 2 };
    })();
    items.push(
      'separator',
      { id: 'h-table', label: 'Table', heading: true },
      { id: 'row-above', label: 'Insert row above', icon: 'i-row-above' },
      { id: 'row-below', label: 'Insert row below', icon: 'i-row-below', shortcut: 'Enter' },
      { id: 'col-left', label: 'Insert column left', icon: 'i-col-left' },
      { id: 'col-right', label: 'Insert column right', icon: 'i-col-right' },
      { id: 'del-row', label: 'Delete row', icon: 'i-row-del', tip: size.rows <= 1 ? 'The only row: the table goes with it' : undefined },
      { id: 'del-col', label: 'Delete column', icon: 'i-col-del', tip: size.cols <= 1 ? 'The only column: the table goes with it' : undefined },
      { id: 'del-table', label: 'Delete table', icon: 'i-trash' },
    );
  }
  openMenu({
    id: 'ctx-menu',
    at: { x: e.clientX, y: e.clientY },
    label: 'Edit',
    items,
    onPick: (id) => void pickEdit(id),
  });
}

/** The editing menu's commands (spell.ts's word menu shares Cut, Copy, and Paste). */
export async function pickEdit(id: string) {
  docEl.focus({ preventScroll: true });
  switch (id) {
    case 'cut':
    case 'copy':
      document.execCommand(id);
      return;
    case 'paste': {
      const text = await invoke<string>('clipboard_text').catch(() => '');
      if (!text) return toast('Nothing to paste: the clipboard has no text');
      return pastePlain(text);
    }
    case 'link':
      return format('link');
    case 'table': case 'code': case 'bullet': case 'ordered': case 'task': case 'quote': case 'rule':
      return insert(id);
    default:
      return tableOp(id as TableAct);
  }
}

/** Read mode's "Edit here": editing starts with the caret at the place clicked (`sp`, the block's data-sourcepos, and
 * how far into its text). */
export async function editAt(sp: string | null, offset: number) {
  await startEdit();
  if (!editing() || !sp) return;
  const el = units().find((u) => u.el.getAttribute('data-sourcepos') === sp)?.el;
  if (el) caretInText(el, offset);
}
/** How far into a block's text a point is (for Edit here), counting what a reader sees. */
export function offsetAtPoint(block: HTMLElement, x: number, y: number): number {
  const r = document.caretRangeFromPoint(x, y);
  if (!r || !block.contains(r.startContainer)) return 0;
  let n = 0;
  const root = textRoot(block);
  const walk = (node: Node): boolean => {
    for (const k of Array.from(node.childNodes)) {
      if (k === r.startContainer) {
        n += k.nodeType === 3 ? r.startOffset : 0;
        return true;
      }
      if (k.nodeType === 3) n += (k as Text).length;
      else if (k instanceof HTMLElement && !k.matches('.anchor, .copy-section, .box, .gone, del.w, button, svg') && !isNestedBlock(k) && walk(k)) return true;
    }
    return false;
  };
  walk(root);
  return n;
}

/** Whether the next letter typed will differ in this style from the text at the caret: a style pressed with nothing
 * selected, or one the browser kept after a backspace. Only a collapsed caret has one. */
function pendingFlip(cmd: 'bold' | 'italic' | 'strikeThrough', node: Node | null): boolean {
  const sel = getSelection();
  if (!node || !sel?.isCollapsed) return false;
  const el = node instanceof Element ? node : node.parentElement;
  if (!el) return false;
  let looks: boolean;
  if (cmd === 'bold') looks = (parseInt(getComputedStyle(el).fontWeight, 10) || 400) >= 600;
  else if (cmd === 'italic') looks = getComputedStyle(el).fontStyle !== 'normal';
  else {
    // A line through is drawn by an ancestor, not inherited: look up to the block.
    looks = false;
    for (let e: Element | null = el; e && docEl.contains(e); e = e.parentElement) {
      if (getComputedStyle(e).textDecorationLine.includes('line-through')) { looks = true; break; }
      if (e === docEl) break;
    }
  }
  let next: boolean;
  try { next = document.queryCommandState(cmd); } catch { return false; }
  return next !== looks;
}

/** The toolbar's lit buttons: what the caret is in. */
export interface Lit {
  block: 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'li' | 'cell' | 'code' | null;
  bold: boolean; italic: boolean; strike: boolean; code: boolean; link: boolean;
  list: B.ListKind | null; quote: boolean; codeBlock: boolean; table: boolean;
}
export function lit(): Lit {
  const h = here();
  const sel = getSelection();
  const node = sel?.rangeCount ? sel.anchorNode : null;
  const inEl = (sel: string) => {
    const e = node instanceof Element ? node : node?.parentElement;
    const hit = e?.closest(sel);
    return !!hit && !!h && h.el.contains(hit) && hit !== h.el;
  };
  const block = !h ? null : h.kind === 'h' ? (h.el.tagName.toLowerCase() as Lit['block']) : h.kind;
  const li = h?.el.closest('li');
  const list = li && docEl.contains(li) ? listKindOf(li.parentElement!) : null;
  // A style pressed with nothing selected, or kept after a backspace took out its last letter, is pending in the
  // browser for the next letter. The browser says what the next letter will look like (queryCommandState, pending
  // style included); where that differs from how the text at the caret looks, the style is flipped from what the
  // page says. So a heading's own weight never lights Bold, and the toolbar always says what typing will do.
  return {
    block,
    bold: inEl('strong, b') !== pendingFlip('bold', node),
    italic: inEl('em, i') !== pendingFlip('italic', node),
    strike: inEl('del, s, strike') !== pendingFlip('strikeThrough', node),
    code: h?.kind !== 'code' && inEl('code'),
    link: inEl('a[href]:not(.anchor)'),
    list,
    quote: !!h?.el.closest('blockquote, .callout'),
    codeBlock: h?.kind === 'code',
    table: h?.kind === 'cell',
  };
}

export function wireEditOps() {
  docEl.addEventListener('keydown', onKey, true);
}
