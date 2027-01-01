// Inline editing's Markdown side: the file's body and its positions, what the source says about each block the page
// lets you edit, a block's DOM turned back into Markdown, and the edits that put it in place. No DOM globals and no
// Tauri here, so node tests it with plain objects shaped like DOM nodes (tests/mdwrite.test.mjs). edit.ts drives it.

/** The part of a DOM node the writer reads; real DOM nodes fit it, and so do the tests' plain objects. */
export interface MNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<MNode>;
  getAttribute?(name: string): string | null;
}
const ELEMENT = 1;
const TEXT = 3;
const tagOf = (n: MNode) => n.nodeName.toUpperCase();
const hasClass = (n: MNode, c: string) => ` ${n.getAttribute?.('class') ?? ''} `.includes(` ${c} `);
const kids = (n: MNode) => Array.from(n.childNodes);

/** An edit to the body: replace [a, b) (string indices) with `text`. */
export interface JEdit { a: number; b: number; text: string }
/** A position as the app's splice takes it: body line from 1, byte column from 1. */
export interface Pos { line: number; col: number }

// ---- The body: its lines, and sourcepos (line, byte column) to string index and back.
const utf8len = (cp: number) => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);

export class Src {
  readonly body: string;
  /** Where each line starts (the body's last entry is the empty line after a final newline, when it has one). */
  readonly starts: number[];
  constructor(body: string) {
    this.body = body.replace(/\r\n/g, '\n');
    this.starts = [0];
    for (let i = 0; i < this.body.length; i++) if (this.body.charCodeAt(i) === 10) this.starts.push(i + 1);
  }
  /** Lines with text in them (not counting the empty one after a final newline). */
  get realLines(): number {
    return this.body.endsWith('\n') ? this.starts.length - 1 : this.starts.length;
  }
  lineStart(line: number): number {
    return this.starts[Math.min(line, this.starts.length) - 1];
  }
  lineEnd(line: number): number {
    return line < this.starts.length ? this.starts[line] - 1 : this.body.length;
  }
  lineText(line: number): string {
    return this.body.slice(this.lineStart(line), this.lineEnd(line));
  }
  /** The line an index is on. */
  lineOf(i: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= i) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }
  /** The index of the character that holds byte `col` (from 1) on `line`; past the line's end, its end. */
  index(line: number, col: number): number {
    if (line > this.starts.length) return this.body.length;
    const end = this.lineEnd(line);
    let bytes = 0;
    for (let i = this.lineStart(line); i < end;) {
      const cp = this.body.codePointAt(i)!;
      const n = utf8len(cp);
      if (col <= bytes + n) return i;
      bytes += n;
      i += cp > 0xffff ? 2 : 1;
    }
    return end;
  }
  /** One past the character that holds byte `col`. */
  after(line: number, col: number): number {
    const i = this.index(line, col);
    if (i >= this.lineEnd(line)) return this.lineEnd(line);
    return i + ((this.body.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);
  }
  pos(i: number): Pos {
    const line = this.lineOf(i);
    let bytes = 0;
    for (let j = this.lineStart(line); j < i;) {
      const cp = this.body.codePointAt(j)!;
      bytes += utf8len(cp);
      j += cp > 0xffff ? 2 : 1;
    }
    return { line, col: bytes + 1 };
  }
  /** A data-sourcepos value ("3:1-5:11", the end inclusive) as [start, end) indices. */
  range(sp: string | null | undefined): [number, number] | null {
    const m = sp?.match(/^(\d+):(\d+)-(\d+):(\d+)$/);
    if (!m) return null;
    const a = this.index(+m[1], +m[2]);
    return [a, Math.max(a, this.after(+m[3], +m[4]))];
  }
  /** [start, end) as a data-sourcepos value. */
  sourcepos(a: number, b: number): string {
    const s = this.pos(a);
    const e = this.pos(Math.max(a, b - 1));
    return `${s.line}:${s.col}-${e.line}:${e.col}`;
  }
}

/** A line with nothing but a container's marks (blockquote > and spaces) on it. */
const blank = (s: string) => /^[ \t>]*$/.test(s);
/** The text before `i` on its line, as the prefix a new line in the same container needs: blockquote marks stay, a
 * list marker (and a task box) become spaces. */
export function prefixAt(src: Src, i: number): string {
  return src.body.slice(src.lineStart(src.lineOf(i)), i).replace(/[^ \t>]/g, ' ');
}
/** The prefix for a block's lines after its first: the second line's own, or else one made from the first. */
function contPrefix(src: Src, a: number, b: number): string {
  const line = src.lineOf(a);
  if (src.lineOf(Math.max(a, b - 1)) > line) return src.lineText(line + 1).match(/^[ \t>]*/)![0];
  return prefixAt(src, a);
}
/** Source text with its container prefixes taken off the lines after the first. */
const stripPrefixes = (s: string) => s.replace(/\n[ \t>]*/g, '\n');

// ---- What the source says about an editable block.
export type Kind = 'p' | 'h' | 'li' | 'cell' | 'code';
export interface Item { indent: string; marker: string; space: string; num: number | null; delim: string; box: number | null }
export interface Shape {
  kind: Kind;
  outer: [number, number];
  /** What a change to the block's text replaces. */
  inner: [number, number];
  /** The prefix for the lines after the first. */
  cont: string;
  /** A fenced code block's fence lines (no closing one at the end of a file that never closed it). */
  fence?: { open: string; close: string | null };
  item?: Item;
}

/** A block's shape from its source range (data-sourcepos). For a list item, `nestedAt` is where the first block nested
 * in it starts (its own text ends before that); `task` says it is a task item, so "[ ] " is not its text. */
export function shape(src: Src, kind: Kind, outer: [number, number], opts: { nestedAt?: number | null; task?: boolean } = {}): Shape {
  const body = src.body;
  const [o0, o1] = outer;
  const line = src.lineOf(o0);
  const eol = src.lineEnd(line);
  if (kind === 'h') {
    const atx = body.slice(o0, eol).match(/^#{1,6}(?:[ \t]+|$)/);
    if (atx) {
      const a = o0 + atx[0].length;
      let t = body.slice(a, Math.min(o1, eol));
      t = t.replace(/(^|[ \t]+)#+[ \t]*$/, '').replace(/[ \t]+$/, '');
      return { kind, outer, inner: [a, a + t.length], cont: '' };
    }
    // Setext: the text lines, without the underline.
    const last = src.lineOf(Math.max(o0, o1 - 1));
    const b = last > line ? src.lineEnd(last - 1) : o1;
    return { kind, outer, inner: [o0, b], cont: contPrefix(src, o0, b) };
  }
  if (kind === 'cell') {
    let a = o0;
    let b = o1;
    while (a < b && /[ \t]/.test(body[a])) a++;
    while (b > a && /[ \t]/.test(body[b - 1])) b--;
    if (a === b) a = b = Math.min(o0 + 1, o1);
    return { kind, outer, inner: [a, b], cont: '' };
  }
  if (kind === 'code') {
    const last = src.lineOf(Math.max(o0, o1 - 1));
    const inner: [number, number] = [o0, src.lineEnd(last)];
    const open = body.slice(o0, eol);
    const cont = prefixAt(src, o0);
    const m = open.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
    if (!m) return { kind, outer, inner, cont };
    let close: string | null = null;
    if (last > line) {
      const lt = src.lineText(last);
      const n = o0 - src.lineStart(line);
      const own = /^[ \t>]*$/.test(lt.slice(0, n)) ? lt.slice(n) : lt.trimStart();
      const c = own.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
      if (c && c[1][0] === m[1][0] && c[1].length >= m[1].length) close = own;
    }
    return { kind, outer, inner, cont, fence: { open, close } };
  }
  if (kind === 'li') {
    const rest = body.slice(o0, eol);
    const m = rest.match(/^([-*+]|(\d{1,9})([.)]))([ \t]+|$)/);
    if (!m) return { kind, outer, inner: outer, cont: contPrefix(src, o0, o1) };
    let a = o0 + m[0].length;
    let box: number | null = null;
    if (opts.task) {
      const t = body.slice(a, eol).match(/^\[[ xX]\](?:[ \t]+|$)/);
      if (t) {
        box = a + 1;
        a += t[0].length;
      }
    }
    let b = o1;
    if (opts.nestedAt != null && opts.nestedAt > a) {
      let l = src.lineOf(opts.nestedAt) - 1;
      while (l > line && blank(src.lineText(l))) l--;
      b = l >= line ? Math.min(src.lineEnd(l), opts.nestedAt) : a;
    }
    while (b > a && /[ \t]/.test(body[b - 1])) b--;
    if (b < a) b = a;
    const item: Item = { indent: body.slice(src.lineStart(line), o0), marker: m[1], space: m[4] || ' ', num: m[2] ? Number(m[2]) : null, delim: m[3] || '', box };
    return { kind, outer, inner: [a, b], cont: contPrefix(src, a, b), item };
  }
  return { kind, outer, inner: outer, cont: contPrefix(src, o0, o1) };
}

/** A block's text as the source spells it (container prefixes off), to compare with what the page writes. */
export function sourceOf(src: Src, sh: Shape): string {
  return stripPrefixes(src.body.slice(sh.inner[0], sh.inner[1]));
}

// ---- The DOM back to Markdown.
export interface InlineOpts {
  /** The file's usual markers for new bold and italic text. */
  strong: string;
  em: string;
  /** A heading or a table cell: one line. */
  flat?: boolean;
  /** A table cell: | is escaped and a line break is <br>. */
  cell?: boolean;
  /** An inline element's Markdown exactly as the file has it, while it is unchanged (null: write it anew). */
  verbatim?: (el: MNode) => string | null;
  /** The file's Markdown for an element even after its text changed, to keep its markers (__ or **, _ or *). */
  original?: (el: MNode) => string | null;
}

/** Visor's own decoration and the page's helpers: never part of the Markdown. */
function skipped(n: MNode): boolean {
  const t = tagOf(n);
  if (['SVG', 'BUTTON', 'INPUT', 'SCRIPT', 'STYLE', 'TEMPLATE'].includes(t)) return true;
  if (t === 'DEL' && hasClass(n, 'w')) return true;
  return ['anchor', 'copy-section', 'footnote-backref', 'box', 'code-head', 'gone', 'gone-tr', 'img-missing'].some((c) => hasClass(n, c));
}
/** Inline HTML a Markdown file may hold, written back as tags. */
const RAW = new Set(['KBD', 'SUB', 'SUP', 'INS', 'U', 'MARK', 'SMALL', 'ABBR', 'Q', 'CITE', 'DFN', 'VAR', 'SAMP', 'TIME']);
const WORD = /[\p{L}\p{N}]/u;

export function textOf(n: MNode): string {
  if (n.nodeType === TEXT) return n.nodeValue ?? '';
  return kids(n).map(textOf).join('');
}

function escText(raw: string, o: InlineOpts, before: string): string {
  const s = raw.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const prev = i ? s[i - 1] : before.slice(-1);
    const next = s[i + 1] ?? '';
    if (c === '\\') out += /[!-/:-@[-`{-~]/.test(next) || next === '' || next === '\n' ? '\\\\' : '\\';
    else if ('`*[]~'.includes(c)) out += `\\${c}`;
    else if (c === '_') out += WORD.test(prev) && WORD.test(next) ? '_' : '\\_';
    else if (c === '<') out += /[A-Za-z/!?]/.test(next) ? '\\<' : '<';
    else if (c === '&') out += /^&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(s.slice(i)) ? '\\&' : '&';
    else if (c === '|' && o.cell) out += '\\|';
    else out += c;
  }
  return out;
}

function codeSpan(raw: string, cell = false): string {
  // In a table cell a | ends the cell even inside code: GitHub's tables want it escaped there too.
  let t = raw.replace(/\u00a0/g, ' ').replace(/\n/g, ' ');
  if (cell) t = t.replace(/\|/g, '\\|');
  if (!t) return '';
  const longest = Math.max(0, ...(t.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  const pad = t.startsWith('`') || t.endsWith('`') || (t.startsWith(' ') && t.endsWith(' ') && t.trim()) ? ' ' : '';
  return fence + pad + t + pad + fence;
}

function dest(u: string): string {
  if (!u) return '<>';
  return /[\s<>()]/.test(u) ? `<${u.replace(/</g, '%3C').replace(/>/g, '%3E')}>` : u;
}

interface Ctx { strong: boolean; em: boolean; del: boolean; link: boolean }

/** The first character of what follows a node among its siblings (an underscore mark is not one next to a letter). */
function nextChar(nodes: MNode[], i: number): string {
  for (let j = i + 1; j < nodes.length; j++) {
    const t = textOf(nodes[j]);
    if (t) return t[0];
  }
  return '';
}

function walk(nodes: MNode[], o: InlineOpts, out: { s: string }, ctx: Ctx) {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.nodeType === TEXT) {
      out.s += escText(n.nodeValue ?? '', o, out.s);
      continue;
    }
    if (n.nodeType !== ELEMENT) continue;
    const t = tagOf(n);
    if (t === 'BR') {
      out.s += o.cell ? '<br>' : '\\\n';
      continue;
    }
    const v = o.verbatim?.(n);
    // The file's own _emphasis_ written back as it was, unless a letter now touches it (it would no longer be one).
    const underscored = v != null && /^_|_$/.test(v) && (WORD.test(out.s.slice(-1)) || WORD.test(nextChar(nodes, i)));
    if (v != null && !underscored) {
      out.s += v;
      continue;
    }
    if (skipped(n)) continue;
    const sub = (c: Ctx) => {
      const inner = { s: out.s };
      walk(kids(n), o, inner, c);
      return inner.s.slice(out.s.length);
    };
    const wrap = (key: 'strong' | 'em' | 'del', marker: string) => {
      if (ctx[key]) {
        walk(kids(n), o, out, ctx);
        return;
      }
      const inner = sub({ ...ctx, [key]: true });
      const lead = inner.match(/^\s*/)![0];
      const trail = inner.slice(lead.length).match(/\s*$/)![0];
      const core = inner.slice(lead.length, inner.length - trail.length);
      if (!core) {
        out.s += inner;
        return;
      }
      // An underscore does not mark emphasis inside a word: use asterisks there.
      const m = marker.includes('_') && (WORD.test(out.s.slice(-1)) || WORD.test(nextChar(nodes, i))) ? marker.replace(/_/g, '*') : marker;
      out.s += lead + m + core + m + trail;
    };
    const orig = () => o.original?.(n) ?? '';
    if (t === 'STRONG' || t === 'B') wrap('strong', orig().match(/^(\*\*|__)/)?.[1] ?? o.strong);
    else if (t === 'EM' || t === 'I') wrap('em', orig().match(/^([*_])/)?.[1] ?? o.em);
    else if (t === 'DEL' || t === 'S' || t === 'STRIKE') wrap('del', '~~');
    else if (t === 'CODE') out.s += codeSpan(textOf(n), o.cell);
    else if (t === 'A') {
      const href = n.getAttribute?.('href') ?? '';
      // The page moves a link's title into data-md-title (tooltip.ts), so the native tip never shows.
      const title = n.getAttribute?.('title') ?? n.getAttribute?.('data-md-title');
      const plain = textOf(n);
      const bare = !title && (plain === href || `mailto:${plain}` === href) && /^(https?:\/\/|mailto:)/i.test(href) && /^[\w:/.?#=&%~+@-]+$/.test(href);
      if (bare && !ctx.link) {
        out.s += WORD.test(out.s.slice(-1)) || /[.,;:!?]$/.test(plain) ? `<${plain}>` : plain;
      } else {
        const inner = sub({ ...ctx, link: true }) || escText(href, o, '');
        out.s += `[${inner}](${dest(href)}${title ? ` "${title.replace(/"/g, '\\"')}"` : ''})`;
      }
    } else if (t === 'IMG') {
      const src = (n.getAttribute?.('src') ?? '').replace(/^http:\/\/vfile\.localhost\//, '');
      const alt = (n.getAttribute?.('alt') ?? '').replace(/[[\]]/g, '\\$&');
      out.s += `![${alt}](${dest(src.startsWith('http') ? src : decodeURIComponent(src))})`;
    } else if (t === 'SUP' && hasClass(n, 'footnote-ref')) out.s += `[^${textOf(n).trim()}]`;
    else if (RAW.has(t)) out.s += `<${t.toLowerCase()}>${sub(ctx)}</${t.toLowerCase()}>`;
    else if (t === 'DIV' || t === 'P') {
      // A block inside the text (the editor puts one there now and then): its own line.
      if (out.s && !out.s.endsWith('\n')) out.s += '\n';
      walk(kids(n), o, out, ctx);
      if (!out.s.endsWith('\n')) out.s += '\n';
    } else walk(kids(n), o, out, ctx);
  }
}

/** Markers that would start a block at the start of a line, made into plain text. */
function lineStarts(s: string): string {
  return s.replace(/(^|\n)(#{1,6}(?=[ \t]|$)|[-+](?=[ \t]|$)|>|=+(?=[ \t]*(\n|$))|-+(?=[ \t]*(\n|$)))/g, '$1\\$2')
    .replace(/(^|\n)(\d{1,9})([.)])(?=[ \t]|$)/g, '$1$2\\$3');
}

/** Inline nodes as Markdown: one line for a heading or cell, else the text's own line breaks (soft wraps) kept. */
export function inlineMd(nodes: ArrayLike<MNode>, o: InlineOpts): string {
  const out = { s: '' };
  walk(Array.from(nodes), o, out, { strong: false, em: false, del: false, link: false });
  let s = out.s;
  if (o.flat) s = s.replace(/\\\n/g, ' ').replace(/[ \t]*\n[ \t]*/g, ' ');
  else s = s.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{2,}/g, '\n');
  s = s.replace(/^\s+/, '').replace(/(?:\\\n|\s)+$/, '');
  return o.flat ? s : lineStarts(s);
}

const NESTED = new Set(['UL', 'OL', 'PRE', 'TABLE', 'BLOCKQUOTE', 'P', 'DETAILS', 'HR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'FIGURE']);
export function isNestedBlock(n: MNode): boolean {
  if (n.nodeType !== ELEMENT) return false;
  const t = tagOf(n);
  return NESTED.has(t) || (t === 'DIV' && (hasClass(n, 'code') || hasClass(n, 'table') || hasClass(n, 'callout')));
}
/** Where a list item's own text lives: inside its task frame, or the item itself. */
export function itemContent(li: MNode): MNode {
  return kids(li).find((k) => k.nodeType === ELEMENT && tagOf(k) === 'DIV' && hasClass(k, 'tx')) ?? li;
}
/** A list item's own inline content: its text up to the first block nested in it. */
export function itemInline(li: MNode): MNode[] {
  const out: MNode[] = [];
  for (const k of kids(itemContent(li))) {
    if (isNestedBlock(k)) break;
    out.push(k);
  }
  return out;
}

/** A code block's text: its text nodes, a line break for each <br> or block the editor put in. */
export function codeText(pre: MNode): string {
  let s = '';
  const go = (n: MNode) => {
    for (const k of kids(n)) {
      if (k.nodeType === TEXT) s += k.nodeValue ?? '';
      else if (k.nodeType !== ELEMENT || skipped(k)) continue;
      else if (tagOf(k) === 'BR') s += '\n';
      else if (tagOf(k) === 'DIV' || tagOf(k) === 'P') {
        if (s && !s.endsWith('\n')) s += '\n';
        go(k);
        if (!s.endsWith('\n')) s += '\n';
      } else go(k);
    }
  };
  go(pre);
  s = s.replace(/\u00a0/g, ' ').replace(/\r/g, '');
  return s.endsWith('\n') ? s.slice(0, -1) : s;
}

/** A block's Markdown as the page shows it now (its text only: a list item's marker and a heading's #s stay). */
export function unitMd(kind: Kind, el: MNode, o: InlineOpts): string {
  if (kind === 'code') return codeText(el);
  if (kind === 'li') return inlineMd(itemInline(el), o);
  if (kind === 'cell') return inlineMd(el.childNodes, { ...o, flat: true, cell: true });
  if (kind === 'h') {
    // A heading's closing #s would be eaten as its end marker.
    return inlineMd(kids(el), { ...o, flat: true }).replace(/(^|[ \t])(#+)$/, '$1\\$2');
  }
  return inlineMd(el.childNodes, o);
}

/** The new text for a changed block's text range: only the part that changed is written fresh, the rest keeps the
 * file's own spelling (`src`, the source of the block; `md0` what the page wrote for it before; `md1` now). */
export function keepSpelling(src: string, md0: string, md1: string): string {
  const max = Math.min(md0.length, md1.length);
  let p = 0;
  while (p < max && md0[p] === md1[p]) p++;
  let s = 0;
  while (s < max - p && md0[md0.length - 1 - s] === md1[md1.length - 1 - s]) s++;
  const mid0 = md0.slice(p, md0.length - s);
  const mid1 = md1.slice(p, md1.length - s);
  // The changed part found in the file's text: after the same text as the page had before it, or before the same
  // text as it had after it.
  if (src.startsWith(md0.slice(0, p)) && src.slice(p, p + mid0.length) === mid0) return src.slice(0, p) + mid1 + src.slice(p + mid0.length);
  const end = src.length - s;
  if (end - mid0.length >= 0 && src.endsWith(md0.slice(md0.length - s)) && src.slice(end - mid0.length, end) === mid0) {
    return src.slice(0, end - mid0.length) + mid1 + src.slice(end);
  }
  return md1;
}

/** Puts a block's container prefix back on its lines after the first (a blank line gets only the quote marks). */
export function reprefix(text: string, cont: string): string {
  return text.split('\n').map((l, i) => (i === 0 ? l : l === '' ? cont.trimEnd() : cont + l)).join('\n');
}

/** A code block written out: its fences as they were (longer when the code holds a fence of its own). */
export function codeBlock(sh: Shape, code: string): string {
  const lines = code === '' ? [] : code.split('\n');
  if (!sh.fence) return reprefix(lines.map((l, i) => (i === 0 ? l : l ? `    ${l}` : '')).join('\n'), sh.cont);
  let { open, close } = sh.fence;
  const run = open.match(/^[ \t]*(`+|~+)/)![1];
  const ch = run[0];
  let need = run.length;
  for (const l of lines) {
    const m = l.match(/^[ \t]{0,3}(`+|~+)[ \t]*$/);
    if (m && m[1][0] === ch && m[1].length >= need) need = m[1].length + 1;
  }
  if (need > run.length) {
    open = open.replace(run, ch.repeat(need));
    close = close?.replace(/(`+|~+)/, ch.repeat(need)) ?? null;
  }
  close ??= open.match(/^[ \t]*(`+|~+)/)![0];
  return reprefix([open, ...lines, close].join('\n'), sh.cont);
}

// ---- New blocks and removed ones.
/** A new list item's lines, after the item `item` (`k`: the first new one after it is 1, then 2, ...). */
export function itemLines(item: Item, k: number, md: string, task: boolean | null): string[] {
  const ind = item.indent.replace(/[^ \t>]/g, ' ');
  const marker = item.num != null ? `${item.num + k}${item.delim}` : item.marker;
  const head = ind + marker + item.space + (task == null ? '' : task ? '[x] ' : '[ ] ');
  const cont = ind + ' '.repeat(marker.length + item.space.length);
  return md.split('\n').map((l, i) => (i ? (l ? cont + l : cont.trimEnd()) : head + l));
}

/** A new paragraph's (or heading's) lines in a container with this prefix. */
export function blockLines(md: string, prefix: string): string[] {
  return md.split('\n').map((l) => (l ? prefix + l : prefix.trimEnd()));
}

/** Inserts lines after the line that `end` (a block's end) is on. Paragraphs get a blank line before them, and after
 * them when the next line is not blank. */
export function insertAfter(src: Src, end: number, lines: string[], para: boolean, prefix: string): JEdit {
  const line = src.lineOf(Math.max(0, end - 1));
  const out = para ? [prefix.trimEnd(), ...lines] : [...lines];
  if (line < src.realLines) {
    if (para && !blank(src.lineText(line + 1))) out.push(prefix.trimEnd());
    const at = src.lineStart(line + 1);
    return { a: at, b: at, text: `${out.join('\n')}\n` };
  }
  const at = src.body.length;
  return { a: at, b: at, text: src.body.endsWith('\n') ? `${out.join('\n')}\n` : `\n${out.join('\n')}` };
}

/** Inserts lines before the block that starts at `start`, when it starts its line (after any quote marks). */
export function insertBefore(src: Src, start: number, lines: string[], para: boolean, prefix: string): JEdit | null {
  const ls = src.lineStart(src.lineOf(start));
  if (!/^[ \t>]*$/.test(src.body.slice(ls, start))) return null;
  const out = para ? [...lines, prefix.trimEnd()] : lines;
  return { a: ls, b: ls, text: `${out.join('\n')}\n` };
}

/** Removes a block's whole lines, and a blank line beside it so the blocks around it keep one between them. */
export function deleteLines(src: Src, outer: [number, number]): JEdit {
  const l1 = src.lineOf(outer[0]);
  const l2 = src.lineOf(Math.max(outer[0], outer[1] - 1));
  const real = src.realLines;
  let a = src.lineStart(l1);
  let b = l2 < src.starts.length ? src.starts[l2] : src.body.length;
  const blankBefore = l1 === 1 || blank(src.lineText(l1 - 1));
  if (l2 < real && blank(src.lineText(l2 + 1)) && blankBefore) b = l2 + 1 < src.starts.length ? src.starts[l2 + 1] : src.body.length;
  else if (l2 >= real && l1 > 1 && blank(src.lineText(l1 - 1))) a = src.lineStart(l1 - 1);
  return { a, b, text: '' };
}

// ---- Applying edits, as the app's splice does, and following positions through them.
export function sortEdits(edits: JEdit[]): JEdit[] {
  return [...edits].sort((x, y) => x.a - y.a || x.b - y.b);
}
export function overlaps(edits: JEdit[]): boolean {
  const s = sortEdits(edits);
  return s.some((e, i) => i > 0 && e.a < s[i - 1].b);
}
export function applyEdits(body: string, edits: JEdit[]): string {
  let out = '';
  let at = 0;
  for (const e of sortEdits(edits)) {
    out += body.slice(at, e.a) + e.text;
    at = e.b;
  }
  return out + body.slice(at);
}
/** Where an index lands after the edits. A start inside a replaced range goes to the start of the new text, an end
 * to its end; an index where text was inserted goes after it, unless it is an end (`end`). */
export function mapIndex(edits: JEdit[], i: number, end = false): number {
  let delta = 0;
  for (const e of sortEdits(edits)) {
    if (i < e.a || (end && i === e.a && e.a === e.b)) break;
    if (i > e.b || (e.a === e.b && i === e.a)) {
      delta += e.text.length - (e.b - e.a);
      continue;
    }
    // Inside [a, b], or at one of its edges.
    if (i === e.a && !end) return e.a + delta;
    return e.a + delta + e.text.length;
  }
  return i + delta;
}
/** Edits as the app takes them: positions as body lines and byte columns. */
export function toPositions(src: Src, edits: JEdit[]): { from: Pos; to: Pos; text: string }[] {
  return sortEdits(edits).map((e) => ({ from: src.pos(e.a), to: src.pos(e.b), text: e.text }));
}

/** The markers the file uses most for bold and italic, for new ones. */
export function usualMarkers(body: string): { strong: string; em: string } {
  const count = (re: RegExp) => (body.match(re) ?? []).length;
  const strong = count(/(^|[^\w_])__\S/g) > count(/\*\*\S/g) ? '__' : '**';
  const em = count(/(^|[^\w*_])_[^\s_]/g) > count(/(^|[^\w*])\*[^\s*]/g) ? '_' : '*';
  return { strong, em };
}
