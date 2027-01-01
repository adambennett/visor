// Edits that change a block's kind or a table's shape, made on the Markdown source itself: a paragraph to a heading, a
// list, a quote, or code and back; a whole list to another kind; rows and columns added to a table or taken out; and
// new blocks (a table, a code block, a list, a quote, a rule) after a block. Each returns the edits to the body and
// where the caret goes in the file as written; editops.ts saves them through the same splice as typing does, then draws
// the page again from the file. Pure, like mdwrite.ts, so node tests it (tests/blocks.test.mjs). Every edit keeps the
// lines around it byte for byte, and new lines take the container prefix (quote marks, list indent) of the block they
// sit beside.
import { deleteLines, inlineMd, mapIndex, prefixAt, sourceOf, type Item, type JEdit, type Shape, Src } from './mdwrite.js';

/** Where the caret goes once the page is drawn again from the new body. */
export type Caret =
  /** In the block whose source range holds `at`, `offset` characters of its text in (or at its end). */
  | { kind: 'text'; at: number; offset: number | 'end' }
  /** The block's text `text` selected (a placeholder to type over). */
  | { kind: 'select'; at: number; text: string }
  /** In a table cell: the table whose range holds `table`, by row (0 is the header) and column. */
  | { kind: 'cell'; table: number; row: number; col: number };
export interface Op { edits: JEdit[]; caret: Caret | null }

export type ListKind = 'bullet' | 'ordered' | 'task';

// ---- Lines and plain text
const lineOf = (src: Src, i: number) => src.lineOf(i);
/** The first and last line of a range. */
function lines(src: Src, r: [number, number]): [number, number] {
  return [lineOf(src, r[0]), lineOf(src, Math.max(r[0], r[1] - 1))];
}
/** A run of whole lines, from the first's start to the last's end (no line ending). */
const span = (src: Src, l1: number, l2: number): [number, number] => [src.lineStart(l1), src.lineEnd(l2)];
const isBlank = (s: string) => /^[ \t>]*$/.test(s);
/** Blank lines for new text over lines l1 to l2, where a line of text right beside it would run into it: an edit that
 * adds one before line l1, one that adds one after line l2 (each with the container's marks), and how far the first
 * moves the text. */
function padding(src: Src, l1: number, l2: number, cont: string): { edits: JEdit[]; shift: number } {
  const b = cont.trimEnd();
  const edits: JEdit[] = [];
  let shift = 0;
  if (l1 > 1 && !isBlank(src.lineText(l1 - 1))) {
    const at = src.lineStart(l1);
    edits.push({ a: at, b: at, text: `${b}\n` });
    shift = b.length + 1;
  }
  if (l2 < src.realLines && !isBlank(src.lineText(l2 + 1))) {
    const at = src.lineEnd(l2);
    edits.push({ a: at, b: at, text: `\n${b}` });
  }
  return { edits, shift };
}

/** A line of text that would start a block of its own (a heading, a list, a quote, a rule, a fence) made plain. */
export function plainStart(t: string): string {
  if (/^(?:#{1,6}(?:[ \t]|$)|[-+*](?:[ \t]|$)|>|(?:[-*_][ \t]*){3,}$|`{3,}|~{3,}|=+[ \t]*$|<[A-Za-z/!?])/.test(t)) return `\\${t}`;
  const m = t.match(/^(\d{1,9})([.)])(?=[ \t]|$)/);
  return m ? `${m[1]}\\${t.slice(m[1].length)}` : t;
}
/** A heading's text written so its last #s are not read as the heading's closing marks. */
const headingText = (t: string) => t.replace(/(^|[ \t])(#+)[ \t]*$/, '$1\\$2');
/** A block's text as one line (a heading holds one). */
const oneLine = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
/** Plain text as Markdown text: what would read as Markdown is escaped (code taken out of a code block). */
function plainMd(text: string): string {
  return inlineMd([{ nodeType: 3, nodeName: '#text', nodeValue: text, childNodes: [] }], { strong: '**', em: '*' });
}
/** A fence for code that may hold fences of its own. */
function fenceFor(code: string): string {
  let n = 3;
  for (const m of code.matchAll(/^[ \t]{0,3}(`{3,})/gm)) n = Math.max(n, m[1].length + 1);
  return '`'.repeat(n);
}

// ---- Paragraphs and headings
/** A paragraph or heading made a heading of `level` (1 to 6), or a paragraph (0). */
export function setHeading(src: Src, sh: Shape, level: number, offset: number | 'end'): Op {
  const body = src.body;
  const [o0, o1] = sh.outer;
  const caret: Caret = { kind: 'text', at: o0, offset };
  if (sh.kind === 'h') {
    const atx = body.slice(o0, src.lineEnd(lineOf(src, o0))).match(/^#{1,6}/);
    if (level === 0) {
      // A heading's text as a paragraph: its #s (and closing #s, or a setext underline) go. A line of text right
      // beside it (a heading needs no blank line, a paragraph does) gets a blank line between.
      const text = sourceOf(src, sh);
      const [l1, l2] = lines(src, sh.outer);
      const pad = padding(src, l1, l2, prefixAt(src, o0));
      return { edits: [...pad.edits, { a: o0, b: o1, text: atx ? plainStart(text) : text }], caret: { kind: 'text', at: o0 + pad.shift, offset } };
    }
    if (atx) return { edits: [{ a: o0, b: o0 + atx[0].length, text: '#'.repeat(level) }], caret };
    return { edits: [{ a: o0, b: o1, text: `${'#'.repeat(level)} ${headingText(oneLine(sourceOf(src, sh)))}` }], caret };
  }
  if (level === 0) return { edits: [], caret: null };
  const text = headingText(oneLine(sourceOf(src, sh)));
  return { edits: [{ a: o0, b: o1, text: `${'#'.repeat(level)}${text ? ` ${text}` : ''}` }], caret };
}

/** A list beside a block, to join: its range, whether it is tight, and the item nearest the block. */
export interface Beside { range: [number, number]; tight: boolean; item: Item }

/** A marker for a new item of `kind`, after `prev` (its next number) or before `next`. */
function markerFor(kind: ListKind, near: Item | null, after: boolean): string {
  if (kind === 'ordered') {
    if (near?.num != null) return `${after ? near.num + 1 : near.num}${near.delim}`;
    return '1.';
  }
  return near && near.num == null ? near.marker : '-';
}

/** A paragraph or heading made a one-item list. A list of the same kind right before or after it takes it in (a
 * tight one with no blank line between; a loose one takes it in across its blank line anyway). */
export function blockToItem(src: Src, sh: Shape, kind: ListKind, prev: Beside | null, next: Beside | null, offset: number | 'end'): Op {
  const body = src.body;
  const [o0, o1] = sh.outer;
  const textLines = sh.kind === 'h' ? [oneLine(sourceOf(src, sh))] : sourceOf(src, sh).split('\n');
  // Numbered after the list before it, or as the list after it starts (Markdown counts on from the first number).
  const marker = prev ? markerFor(kind, prev.item, true) : next ? markerFor(kind, next.item, false) : markerFor(kind, null, true);
  const head = `${marker} ${kind === 'task' ? '[ ] ' : ''}`;
  const cont = prefixAt(src, o0) + ' '.repeat(marker.length + 1);
  let text = head + textLines[0] + textLines.slice(1).map((l) => `\n${l ? cont + l : cont.trimEnd()}`).join('');
  let a = o0;
  let b = o1;
  let at = o0;
  const l1 = lineOf(src, o0);
  const lineHead = body.slice(src.lineStart(l1), o0);
  if (prev?.tight) {
    // From the end of the list's last line: the blank lines between go.
    a = src.lineEnd(lineOf(src, Math.max(prev.range[0], prev.range[1] - 1)));
    text = `\n${lineHead}${text}`;
    at = a + 1 + lineHead.length;
  }
  if (next?.tight) {
    b = src.lineStart(lineOf(src, next.range[0]));
    text = `${text}\n`;
  }
  return { edits: [{ a, b, text }], caret: { kind: 'text', at, offset } };
}

/** The items of one list, in order, with their shapes (each a list item's, with its marker). */
export interface ListShape { range: [number, number]; items: Shape[] }

/** A list item made a paragraph (or a heading of `level`): the list splits around it. */
export function itemToBlock(src: Src, list: ListShape, index: number, level: number, offset: number | 'end'): Op | string {
  const sh = list.items[index];
  if (!sh?.item) return 'This item cannot be changed here';
  const [l1, l2] = lines(src, sh.outer);
  const pre = sh.item.indent.replace(/[^ \t>]/g, ' ');
  const raw = sourceOf(src, sh).split('\n');
  const own = level ? [`${'#'.repeat(level)}${raw.join(' ').trim() ? ` ${headingText(oneLine(raw.join('\n')))}` : ''}`] : raw.map(plainStart);
  // A blank line wherever a line of text is right beside it: an item next to it, or a paragraph a list interrupted.
  const before = l1 > 1 && !isBlank(src.lineText(l1 - 1));
  const after = l2 < src.realLines && !isBlank(src.lineText(l2 + 1));
  const blankLine = pre.trimEnd();
  const out = [...(before ? [blankLine] : []), ...own.map((l) => (l ? pre + l : blankLine)), ...(after ? [blankLine] : [])];
  const [a, b] = span(src, l1, l2);
  const at = a + (before ? blankLine.length + 1 : 0) + pre.length;
  return { edits: [{ a, b, text: out.join('\n') }], caret: { kind: 'text', at, offset } };
}

/** A whole list made another kind: each item's marker (and task box) changes, and the lines under an item move to its
 * new text column, so what is nested in it stays nested. */
export function relist(src: Src, list: ListShape, kind: ListKind, caretItem: number, offset: number | 'end'): Op | string {
  const body = src.body;
  const edits: JEdit[] = [];
  const first = list.items[0]?.item;
  if (!first) return 'This list cannot be changed here';
  const start = first.num ?? 1;
  const delim = first.delim || '.';
  const bullet = first.num == null ? first.marker : '-';
  let caretAt = 0;
  list.items.forEach((sh, k) => {
    const it = sh.item!;
    const o0 = sh.outer[0];
    const marker = kind === 'ordered' ? `${start + k}${delim}` : bullet;
    // The old head: marker, its space, and a task box with its space.
    let headEnd = o0 + it.marker.length + it.space.length;
    if (it.box != null) {
      const m = body.slice(headEnd).match(/^\[[ xX]\](?:[ \t]+|$)/);
      if (m) headEnd += m[0].length;
    }
    const keptBox = it.box != null ? body.slice(it.box - 1, it.box + 2) : '[ ]';
    const head = `${marker} ${kind === 'task' ? `${keptBox} ` : ''}`;
    edits.push({ a: o0, b: headEnd, text: head });
    if (k === caretItem) caretAt = o0;
    const delta = marker.length + 1 - (it.marker.length + it.space.length);
    if (!delta) return;
    const [l1, l2] = lines(src, sh.outer);
    const col = it.indent.length;
    for (let l = l1 + 1; l <= l2; l++) {
      const t = src.lineText(l);
      if (isBlank(t) || t.length < col) continue;
      const at = src.lineStart(l) + col;
      if (delta > 0) edits.push({ a: at, b: at, text: ' '.repeat(delta) });
      else {
        const sp = body.slice(at, at - delta).match(/^ */)![0].length;
        if (sp) edits.push({ a: at, b: at + sp, text: '' });
      }
    }
  });
  // The caret's item: its marker is replaced from its start, which the edits before it move.
  return { edits, caret: { kind: 'text', at: mapIndex(edits, caretAt), offset } };
}

// ---- Quotes and code
/** A block (or a whole list or table) put in a quote: "> " at the block's column on each of its lines. */
export function quoteOn(src: Src, range: [number, number], unitStart: number, offset: number | 'end'): Op {
  const [l1, l2] = lines(src, range);
  const col = range[0] - src.lineStart(l1);
  const edits: JEdit[] = [];
  for (let l = l1; l <= l2; l++) {
    const t = src.lineText(l);
    const at = src.lineStart(l) + Math.min(col, t.length);
    edits.push({ a: at, b: at, text: t.length > col ? '> ' : '>' });
  }
  // The caret's block moved right by the marks on the lines before and on its own line.
  const shift = 2 * (lineOf(src, unitStart) - l1 + 1);
  return { edits, caret: { kind: 'text', at: unitStart + shift, offset } };
}

/** A whole quote taken off: one level of > (and its space) from each of its lines. Lazy lines stay as they are. A line
 * of text right beside the quote gets a blank line between, or the two would run together. */
export function quoteOff(src: Src, range: [number, number], unitStart: number, offset: number | 'end'): Op {
  const [l1, l2] = lines(src, range);
  const col = range[0] - src.lineStart(l1);
  const pad = padding(src, l1, l2, prefixAt(src, range[0]));
  const edits: JEdit[] = [...pad.edits];
  let shift = 0;
  const unitLine = lineOf(src, unitStart);
  for (let l = l1; l <= l2; l++) {
    const t = src.lineText(l);
    const m = t.slice(col).match(/^ {0,3}> ?/);
    if (!m) continue;
    const at = src.lineStart(l) + col;
    edits.push({ a: at, b: at + m[0].length, text: '' });
    if (l <= unitLine) shift += m[0].length;
  }
  return { edits, caret: { kind: 'text', at: Math.max(range[0], unitStart - shift) + pad.shift, offset } };
}

/** A paragraph or heading made a fenced code block of its text (`text`, as the page shows it). */
export function blockToCode(src: Src, sh: Shape, text: string, offset: number | 'end'): Op {
  const [o0, o1] = sh.outer;
  const cont = prefixAt(src, o0);
  const fence = fenceFor(text);
  const body = text.split('\n').map((l) => (l ? cont + l : cont.trimEnd()));
  return { edits: [{ a: o0, b: o1, text: [fence, ...body, cont + fence].join('\n') }], caret: { kind: 'text', at: o0, offset } };
}

/** A fenced code block made paragraphs of its text (each blank line starts a new one); empty, it goes. */
export function codeToBlocks(src: Src, sh: Shape, code: string, offset: number | 'end'): Op {
  const [o0, o1] = sh.outer;
  const cont = prefixAt(src, o0);
  const paras = code.split(/\n[ \t]*\n+/).map((p) => plainMd(p)).filter(Boolean);
  if (!paras.length) {
    const e = deleteLines(src, sh.outer);
    return { edits: [e], caret: { kind: 'text', at: e.a, offset: 0 } };
  }
  const text = paras.map((p) => p.split('\n').map((l, i) => (i ? cont + l : l)).join('\n')).join(`\n${cont.trimEnd()}\n${cont}`);
  // A fence needs no blank line beside it, a paragraph does.
  const [l1, l2] = lines(src, sh.outer);
  const pad = padding(src, l1, l2, cont);
  return { edits: [...pad.edits, { a: o0, b: o1, text }], caret: { kind: 'text', at: o0 + pad.shift, offset } };
}

// ---- New blocks after a block (or at the end of the file)
export type NewBlock = 'table' | 'code' | 'bullet' | 'ordered' | 'task' | 'quote' | 'rule';

/** The lines of a new block, and where its caret goes in them: a line index and a text to select, or the end. */
function newLines(kind: NewBlock, near: Near): string[] {
  // A list right beside a new one of the same kind would take it in: the new one uses the other bullet (or delimiter).
  const other = (k: ListKind, it: Item | null, itKind: ListKind | null) => {
    if (!it || itKind == null || (itKind === 'ordered') !== (k === 'ordered')) return null;
    return k === 'ordered' ? (it.delim === ')' ? '.' : ')') : it.marker === '-' ? '*' : '-';
  };
  const pick = (k: ListKind) => other(k, near.before, near.beforeKind) ?? other(k, near.after, near.afterKind);
  switch (kind) {
    case 'table':
      return ['|  |  |  |', '| --- | --- | --- |', '|  |  |  |', '|  |  |  |'];
    case 'code':
      return ['```', '```'];
    case 'bullet':
      return [`${pick('bullet') ?? '-'} `];
    case 'task':
      return [`${pick('task') ?? '-'} [ ] `];
    case 'ordered':
      return [`1${pick('ordered') ?? '.'} `];
    case 'quote':
      return ['> Quote'];
    case 'rule':
      return ['---'];
  }
}

const NOT_NEAR = { before: null, beforeKind: null, after: null, afterKind: null };
type Near = { before: Item | null; beforeKind: ListKind | null; after: Item | null; afterKind: ListKind | null };

/** A new block after the top-level block that ends at `end` (null: at the end of the file), with a blank line on each
 * side. `near` says what lists are beside the place, so a new list does not join one of them. */
export function insertBlock(src: Src, end: number | null, kind: NewBlock, near: Near = NOT_NEAR): Op {
  const body = src.body;
  const block = newLines(kind, near).join('\n');
  const empty = (l: number) => /^[ \t]*$/.test(src.lineText(l));
  const last = end == null ? src.realLines : lineOf(src, Math.max(0, end - 1));
  let a: number;
  let b: number;
  let lead: number;
  let text: string;
  if (last >= src.realLines) {
    // At the end of the file: after one blank line, ending as the file did (with a final newline or without).
    const kept = body.replace(/[ \t\n]*$/, '');
    a = kept.length;
    b = body.length;
    lead = kept ? 2 : 0;
    text = kept ? `\n\n${block}${body.endsWith('\n') ? '\n' : ''}` : `${block}\n`;
  } else {
    // After the block's last line: a blank line, the block, and a blank line unless the next line is one.
    a = b = src.lineStart(last + 1);
    lead = 1;
    text = `\n${block}\n${empty(last + 1) ? '' : '\n'}`;
  }
  const start = a + lead;
  const caret: Caret | null =
    kind === 'table' ? { kind: 'cell', table: start, row: 0, col: 0 }
    : kind === 'quote' ? { kind: 'select', at: start + 2, text: 'Quote' }
    : kind === 'rule' ? null
    : { kind: 'text', at: start, offset: 'end' };
  return { edits: [{ a, b, text }], caret };
}

// ---- Tables
interface Row { before: string; cells: string[]; after: string }
/** A table row's text split at its pipes (an escaped \| is text), keeping each cell's own spacing. */
export function splitRow(t: string): Row {
  const pipes: number[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== '|') continue;
    let bs = 0;
    for (let j = i - 1; j >= 0 && t[j] === '\\'; j--) bs++;
    if (bs % 2 === 0) pipes.push(i);
  }
  const first = t.search(/\S/);
  const last = t.length - (t.match(/\s*$/)![0].length) - 1;
  const lead = pipes.length > 0 && pipes[0] === first;
  const trail = pipes.length > (lead ? 1 : 0) && pipes[pipes.length - 1] === last;
  const inner = pipes.slice(lead ? 1 : 0, trail ? -1 : undefined);
  const from = lead ? pipes[0] + 1 : 0;
  const to = trail ? pipes[pipes.length - 1] : t.length;
  const cells: string[] = [];
  let at = from;
  for (const p of inner) {
    cells.push(t.slice(at, p));
    at = p + 1;
  }
  cells.push(t.slice(at, to));
  return { before: lead ? t.slice(0, pipes[0] + 1) : '', cells, after: trail ? t.slice(pipes[pipes.length - 1]) : '' };
}
export function joinRow(r: Row): string {
  // An empty first or last cell needs its outer pipe, or the row would lose it; so does a row of one cell, which
  // without a pipe is not a table row at all.
  const one = r.cells.length === 1;
  const before = r.before || (one || (r.cells.length && !r.cells[0].trim()) ? '|' : '');
  const after = r.after || (one || (r.cells.length && !r.cells[r.cells.length - 1].trim()) ? '|' : '');
  return before + r.cells.join('|') + after;
}
const EMPTY = '  ';
const emptyRow = (n: number) => `|${Array(n).fill(EMPTY).join('|')}|`;

interface Table { l1: number; l2: number; prefixes: string[]; rows: string[]; cols: number }
function tableOf(src: Src, range: [number, number]): Table {
  const [l1, l2] = lines(src, range);
  const col = range[0] - src.lineStart(l1);
  const prefixes: string[] = [];
  const rows: string[] = [];
  for (let l = l1; l <= l2; l++) {
    const t = src.lineText(l);
    const n = Math.min(col, t.match(/^[ \t>]*/)![0].length);
    prefixes.push(t.slice(0, n));
    rows.push(t.slice(n));
  }
  return { l1, l2, prefixes, rows, cols: splitRow(rows[0]).cells.length };
}
/** The table's lines written back from new rows, as one edit over its lines. */
function rewrite(src: Src, t: Table, rows: string[], prefixes: string[]): JEdit {
  const [a, b] = span(src, t.l1, t.l2);
  return { a, b, text: rows.map((r, i) => prefixes[i] + r).join('\n') };
}

/** A blank row above or below a row (0 is the header: a row above it becomes the header, and the old one the first
 * row of the body). */
export function insertRow(src: Src, range: [number, number], row: number, below: boolean, col: number): Op {
  const t = tableOf(src, range);
  const blank = emptyRow(t.cols);
  const rows = [...t.rows];
  const prefixes = [...t.prefixes];
  let at: number;
  if (row === 0 && !below) {
    rows.splice(0, 0, blank);
    prefixes.splice(0, 0, t.prefixes[0]);
    // Now: new header, old header, delimiter, ... : the delimiter goes back to second place.
    const [delim] = rows.splice(2, 1);
    rows.splice(1, 0, delim);
    const [dp] = prefixes.splice(2, 1);
    prefixes.splice(1, 0, dp);
    at = 0;
  } else {
    // Body row r is line r + 1 (the delimiter is line 1); below the header is the first body row.
    const line = below ? (row === 0 ? 2 : row + 2) : row + 1;
    rows.splice(line, 0, blank);
    prefixes.splice(line, 0, t.prefixes[t.prefixes.length - 1]);
    at = below ? row + 1 : row;
  }
  return { edits: [rewrite(src, t, rows, prefixes)], caret: { kind: 'cell', table: range[0], row: at, col } };
}

/** A row taken out. The header's place goes to the first row of the body; the last row takes the table with it. */
export function deleteRow(src: Src, range: [number, number], row: number, col: number): Op {
  const t = tableOf(src, range);
  const bodyRows = t.rows.length - 2;
  if (row === 0 && bodyRows === 0) return deleteTable(src, range);
  const rows = [...t.rows];
  const prefixes = [...t.prefixes];
  if (row === 0) {
    rows.splice(0, 1);
    prefixes.splice(0, 1);
    // Now: delimiter, first body row, ...: the first body row is the header, with as many cells as the delimiter row
    // (a body row may have fewer or more; a header may not).
    [rows[0], rows[1]] = [rows[1], rows[0]];
    const head = splitRow(rows[0]);
    while (head.cells.length < t.cols) head.cells.push(EMPTY);
    head.cells.length = t.cols;
    rows[0] = joinRow(head);
  } else {
    rows.splice(row + 1, 1);
    prefixes.splice(row + 1, 1);
  }
  return { edits: [rewrite(src, t, rows, prefixes)], caret: { kind: 'cell', table: range[0], row: Math.min(row, bodyRows - 1), col } };
}

/** A blank column left or right of a column, on every row (the delimiter row gets ---). */
export function insertCol(src: Src, range: [number, number], col: number, right: boolean, row: number): Op {
  const t = tableOf(src, range);
  const at = right ? col + 1 : col;
  const rows = t.rows.map((text, i) => {
    const r = splitRow(text);
    while (r.cells.length < at) r.cells.push(i === 1 ? ' --- ' : EMPTY);
    r.cells.splice(at, 0, i === 1 ? ' --- ' : EMPTY);
    // A new last column closes the row with a pipe (a row written without one would end in a space).
    if (at === r.cells.length - 1 && !r.after) r.after = '|';
    return joinRow(r);
  });
  return { edits: [rewrite(src, t, rows, t.prefixes)], caret: { kind: 'cell', table: range[0], row, col: at } };
}

/** A column taken out of every row; the last column takes the table with it. */
export function deleteCol(src: Src, range: [number, number], col: number, row: number): Op {
  const t = tableOf(src, range);
  if (t.cols <= 1) return deleteTable(src, range);
  const rows = t.rows.map((text) => {
    const r = splitRow(text);
    if (col < r.cells.length) r.cells.splice(col, 1);
    return joinRow(r);
  });
  return { edits: [rewrite(src, t, rows, t.prefixes)], caret: { kind: 'cell', table: range[0], row, col: Math.min(col, t.cols - 2) } };
}

/** The whole table taken out (with a blank line beside it). */
export function deleteTable(src: Src, range: [number, number]): Op {
  const e = deleteLines(src, range);
  return { edits: [e], caret: { kind: 'text', at: e.a, offset: 0 } };
}

/** How many rows (with the header) and columns a table has, from its source. */
export function tableSize(src: Src, range: [number, number]): { rows: number; cols: number } {
  const t = tableOf(src, range);
  return { rows: t.rows.length - 1, cols: t.cols };
}
