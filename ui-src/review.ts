// Review marks: what changed since the file was last read. The app (visor-core's review diff) says which blocks are
// new or changed, by their first source line, and which were removed; this puts the marks on the page: a bar in the
// left margin, the changed words tinted (and the old ones struck, unless Removed words is off), a red divider where
// blocks were taken out, ticks on the ruler, dots in the Outline, and the bar over the page with the count, Next
// change (F8), and Mark as read.
import { type Doc } from './bridge.js';
import { $ } from './dom.js';
import { ago, esc } from './format.js';
import { prefs, savePrefs } from './prefs.js';

export type Tag = 'h' | 'p' | 'li' | 'tr' | 'code' | 'hr';
export type Run = { op: 'same'; n: number } | { op: 'add'; n: number } | { op: 'del'; text: string };
export interface Mark { kind: 'new' | 'chg'; tag: Tag; line: number; words?: Run[] }
export interface Removed { before: { tag: Tag; line: number } | null; label: string; items: { tag: Tag; text: string }[] }
export interface Review {
  marks: Mark[];
  removed: Removed[];
  counts: { new: number; changed: number; removed: number };
  rewritten: boolean;
}

/** What a marked element is: new, changed, or the divider where blocks were removed. */
/** What changed in a file since it was last read, as the dots in the Outline, Files, and Quick open show it. */
export type MarkKind = 'new' | 'chg' | 'del';
export const MARK_TIP: Record<MarkKind, string> = {
  new: 'New text since you last read it',
  chg: 'Changed since you last read it',
  del: 'Text was removed since you last read it',
};

const app = $('app');
const docEl = $('doc');
const scroller = $('scroller');

function tagOf(el: Element): Tag | null {
  const n = el.tagName;
  if (/^H[1-6]$/.test(n)) return 'h';
  return ({ P: 'p', LI: 'li', TR: 'tr', PRE: 'code', HR: 'hr' } as Record<string, Tag>)[n] ?? null;
}

/** The page's block elements by kind and first source line (comrak's data-sourcepos), e.g. "li:12". */
function blocks(): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>();
  docEl.querySelectorAll<HTMLElement>('[data-sourcepos]').forEach((el) => {
    const tag = tagOf(el);
    const line = parseInt(el.dataset.sourcepos || '', 10);
    const key = `${tag}:${line}`;
    if (tag && line && !map.has(key)) map.set(key, el);
  });
  return map;
}

/** The element that wears the mark: the code card rather than its <pre>. */
function target(el: HTMLElement): HTMLElement {
  return el.tagName === 'PRE' ? (el.closest<HTMLElement>('.code') ?? el) : el;
}

/** Lines every margin mark up with the page's own left edge, whatever the block's indent (a nested item, a quote). */
function alignMargin(el: HTMLElement) {
  const zoom = parseFloat(docEl.style.zoom || '1') || 1;
  const padding = parseFloat(getComputedStyle(docEl).paddingLeft) || 0;
  const edge = docEl.getBoundingClientRect().left + padding * zoom;
  const offset = (el.getBoundingClientRect().left - edge) / zoom + el.clientLeft;
  el.style.setProperty('--mk-x', `${Math.round(-30 - offset)}px`);
}

// ---- Words: the element's text split as visor-core splits the block's text (review.rs `token_spans`): a run of
// letters, digits, and _ is a word; a run of other characters that are not spaces is a token of its own.
interface Piece { node: Text; start: number; end: number }
type Word = Piece[];
const TOKEN = /[\p{Alphabetic}\p{N}_]+|[^\s\p{Alphabetic}\p{N}_]+/gu;
const WORD = /^[\p{Alphabetic}\p{N}_]/u;

/** An element's text as the reader sees it: without the words a review mark shows struck out. */
export function shownText(el: Element): string {
  let s = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!n.parentElement?.closest('del.w')) s += n.nodeValue;
  return s;
}

/** Never part of a block's words: Visor's own decoration, and in a list item, the blocks nested in it. */
const DECOR = '.anchor, .footnote-backref, .code-head, svg, .gone, .box, del.w';
const NESTED = 'ul, ol, .code, pre, .table, table, blockquote, .callout, details';
const BREAKS = new Set(['TD', 'TH', 'P', 'LI', 'DIV', 'BR', 'IMG', 'TR', 'PRE']);

function wordsOf(root: HTMLElement): Word[] {
  const nested = root.tagName === 'LI';
  const words: Word[] = [];
  let open: Word | null = null;
  /** Whether the open word is letters and digits (or punctuation): a word goes on into the next text node only as
   * the same kind. */
  let openIsWord = false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT;
      const el = n as Element;
      if (el.matches(DECOR) || (nested && el.matches(NESTED))) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if (BREAKS.has((n as Element).tagName)) open = null;
      continue;
    }
    const node = n as Text;
    const text = node.data;
    for (const m of text.matchAll(TOKEN)) {
      const piece = { node, start: m.index!, end: m.index! + m[0].length };
      const isWord = WORD.test(m[0]);
      if (open && m.index === 0 && isWord === openIsWord) open.push(piece);
      else {
        open = [piece];
        words.push(open);
      }
      openIsWord = isWord;
    }
    if (!text.length || /\s$/.test(text)) open = null;
  }
  return words;
}

/** Tints a changed block's new words and puts the old ones, struck, where they were. False when the page's words do
 * not line up with the diff's (the block is then marked without tints). */
function tintWords(root: HTMLElement, runs: Run[]): boolean {
  const words = wordsOf(root);
  const expected = runs.reduce((n, r) => n + (r.op === 'del' ? 0 : r.n), 0);
  if (words.length !== expected) return false;
  type Op = { node: Text; at: number; end: number; del?: string };
  const ops: Op[] = [];
  let w = 0;
  for (const r of runs) {
    if (r.op === 'same') w += r.n;
    else if (r.op === 'add') {
      // One tint per text node the added words cover.
      const span = new Map<Text, Op>();
      for (const piece of words.slice(w, w + r.n).flat()) {
        const op = span.get(piece.node);
        if (op) op.end = Math.max(op.end, piece.end);
        else span.set(piece.node, { node: piece.node, at: piece.start, end: piece.end });
      }
      ops.push(...span.values());
      w += r.n;
    } else if (w < words.length) {
      const first = words[w][0];
      ops.push({ node: first.node, at: first.start, end: first.start, del: r.text });
    } else if (words.length) {
      const last = words[words.length - 1];
      const piece = last[last.length - 1];
      ops.push({ node: piece.node, at: piece.end, end: piece.end, del: r.text });
    }
  }
  // From the end of each text node backwards, so earlier offsets stay good; at one offset, a tint before a removal.
  ops.sort((a, b) => b.at - a.at || (a.del ? 1 : 0) - (b.del ? 1 : 0));
  for (const op of ops) {
    if (op.del !== undefined) {
      const del = document.createElement('del');
      del.className = 'w';
      del.textContent = op.del;
      const rest = op.node.splitText(op.at);
      const atEnd = !rest.data.length;
      op.node.after(...(atEnd ? [' ', del] : [del, ' ']));
    } else {
      const range = document.createRange();
      range.setStart(op.node, op.at);
      range.setEnd(op.node, op.end);
      const ins = document.createElement('ins');
      ins.className = 'w';
      range.surroundContents(ins);
    }
  }
  return true;
}

// ---- Removed blocks: a red divider that opens to show what was taken out
function divider(gone: Removed, inside: 'li' | 'tr' | null): HTMLElement {
  const body = gone.items.map((i) => `<p><del class="w">${esc(i.text || '(empty)')}</del></p>`).join('');
  const html = `<div class="gone-row"><span class="ln"></span><button class="pill" type="button">${esc(gone.label)} removed · Show</button><span class="ln"></span></div><div class="gone-body" hidden>${body}</div>`;
  if (inside === 'tr') {
    const tr = document.createElement('tr');
    tr.className = 'gone-tr';
    tr.dataset.mk = 'del';
    tr.innerHTML = `<td colspan="99"><div class="gone">${html}</div></td>`;
    return tr;
  }
  const el = document.createElement(inside === 'li' ? 'li' : 'div');
  el.className = 'gone';
  el.dataset.mk = 'del';
  el.innerHTML = html;
  return el;
}

/** Opens or closes a removed-blocks divider (its pill was clicked). */
export function toggleGone(pill: HTMLElement) {
  const gone = pill.closest('.gone');
  const body = gone?.querySelector<HTMLElement>('.gone-body');
  if (!gone || !body) return;
  body.hidden = !body.hidden;
  pill.textContent = pill.textContent!.replace(/· (Show|Hide)$/, body.hidden ? '· Show' : '· Hide');
}

// ---- Drawing: the marks on the page and the bar over it
let marked: HTMLElement[] = [];
/** While editing: each marked block's own text as drawn, so typing in it can take its mark away. */
let drawnText = new WeakMap<HTMLElement, { block: HTMLElement; text: string }>();
let barsOnly = false;

/** A block's own text: in a list item, without the blocks nested in it (typing there is not typing in the item). */
function ownText(el: HTMLElement): string {
  if (el.tagName !== 'LI') return el.textContent || '';
  let out = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === Node.ELEMENT_NODE && (n as Element).matches(NESTED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeType === Node.TEXT_NODE) out += n.nodeValue;
  return out;
}

/** Puts a document's review marks on the page (just drawn by the reader) and fills the bar. A mostly rewritten file
 * shows only the bar, until "Show marks" (`showAll`). `bars` (the page is about to be edited): the marks are the
 * margin bars alone, with no tinted or struck words and no removed divider, none of which can be typed in; where
 * blocks were removed, a red dot sits on the block after. */
export function drawReview(d: Doc, showAll: boolean, bars = false) {
  marked = [];
  drawnText = new WeakMap();
  barsOnly = bars;
  // Review marks off (Settings): the page stays clean; the copies are still kept, so turning them on shows them.
  const r = prefs.marks ? d.review : null;
  app.classList.toggle('s-review', !!r);
  app.classList.toggle('hide-del', !prefs.removedWords);
  if (!r) return;
  drawBar(d, r, r.rewritten && !showAll);
  if (r.rewritten && !showAll) return;
  const map = blocks();
  for (const m of r.marks) {
    const el = map.get(`${m.tag}:${m.line}`);
    if (!el) continue;
    const t = target(el);
    t.classList.add('mk', `mk-${m.kind}`);
    t.dataset.mk = m.kind;
    if (bars) drawnText.set(t, { block: el, text: ownText(el) });
    else if (m.words && m.kind === 'chg') tintWords(el, m.words);
  }
  for (const g of r.removed) {
    const at = g.before ? map.get(`${g.before.tag}:${g.before.line}`) : null;
    if (bars) {
      // A table row's dot goes on its table; removed at the very end, on the last block, below it.
      const last = docEl.lastElementChild as HTMLElement | null;
      const el = at ? (at.tagName === 'TR' ? (at.closest<HTMLElement>('.table, table') ?? at) : target(at)) : last;
      if (!el) continue;
      el.classList.add(at ? 'mk-gone-at' : 'mk-gone-end');
      if (!el.dataset.mk) el.dataset.mk = 'del';
      continue;
    }
    if (at) {
      const inside = at.tagName === 'LI' ? 'li' : at.tagName === 'TR' ? 'tr' : null;
      target(at).before(divider(g, inside));
    } else docEl.append(divider(g, null));
  }
  marked = Array.from(docEl.querySelectorAll<HTMLElement>('[data-mk]'));
  for (const el of marked) if (el.tagName !== 'TR') alignMargin(el);
}

const MARK_CLASSES = ['mk', 'mk-new', 'mk-chg', 'mk-gone-at', 'mk-gone-end', 'mk-flash'];
function unmark(el: HTMLElement, all: boolean) {
  el.classList.remove(...(all ? MARK_CLASSES : ['mk', 'mk-new', 'mk-chg', 'mk-flash']));
  if (all || !el.classList.contains('mk-gone-at') && !el.classList.contains('mk-gone-end')) delete el.dataset.mk;
  else el.dataset.mk = 'del';
}

let dropFrame = 0;
/** While editing: a marked block you typed in loses its mark (what you write is yours, and a save keeps it unmarked);
 * a block the editor made by copying a marked one (Enter splits a paragraph) never wears one. */
export function dropTypedMarks() {
  if (!barsOnly || dropFrame) return;
  dropFrame = requestAnimationFrame(() => {
    dropFrame = 0;
    let changed = false;
    for (const el of docEl.querySelectorAll<HTMLElement>('[data-mk]')) {
      const was = drawnText.get(el);
      const gone = el.classList.contains('mk-gone-at') || el.classList.contains('mk-gone-end');
      if (!marked.includes(el)) {
        unmark(el, true);
        changed = true;
      } else if (was && el.classList.contains('mk') && (!was.block.isConnected || ownText(was.block) !== was.text)) {
        unmark(el, !gone);
        changed = true;
      }
    }
    if (changed) syncTicks(true);
  });
}

/** While editing: the marks come off and the bar goes (Mark as read). */
export function clearMarks() {
  for (const el of docEl.querySelectorAll<HTMLElement>('[data-mk]')) unmark(el, true);
  marked = [];
  app.classList.remove('s-review');
  syncTicks(true);
}

/** While editing, after a save: the bar's counts follow it, and it goes once nothing is left to read. */
export function reviewSaved(d: Doc, showAll: boolean) {
  const r = prefs.marks ? d.review : null;
  if (!r) return clearMarks();
  drawBar(d, r, r.rewritten && !showAll);
}

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function drawBar(d: Doc, r: Review, hidden: boolean) {
  $('rb-title').textContent = barsOnly
    ? 'Unread changes stay marked while you edit'
    : r.rewritten ? 'Mostly rewritten since you last read it' : 'Changed since you last read it';
  const chips: string[] = [];
  if (r.counts.new) chips.push(`<span class="chip new"><i></i>${r.counts.new} new</span>`);
  if (r.counts.changed) chips.push(`<span class="chip chg"><i></i>${r.counts.changed} changed</span>`);
  if (r.counts.removed) chips.push(`<span class="chip del"><i></i>${r.counts.removed} removed</span>`);
  $('rb-chips').innerHTML = chips.join('');
  $('rb-show').hidden = !hidden;
  $('rb-prev').hidden = hidden;
  $('rb-next').hidden = hidden;
  $('rb-del').hidden = hidden;
  $('rb-del-tog').classList.toggle('on', prefs.removedWords);
  updateBarTimes(d);
}

/** "You read it Mon, Dec 1, 4:12 PM · saved 2 min ago", kept fresh while the bar shows. */
export function updateBarTimes(d: Doc | null) {
  if (!d?.review) return;
  if (barsOnly) {
    $('rb-sub').textContent = 'Typing inside a marked part clears its mark · Mark as read clears them all';
    return;
  }
  const parts = [];
  if (d.readAt) parts.push(`You read it ${when(d.readAt)}`);
  if (d.modified) parts.push(`saved ${ago(d.modified)}`);
  $('rb-sub').textContent = parts.join(' · ');
}

export function toggleRemovedWords() {
  prefs.removedWords = !prefs.removedWords;
  savePrefs();
  app.classList.toggle('hide-del', !prefs.removedWords);
  $('rb-del-tog').classList.toggle('on', prefs.removedWords);
}

function topOf(el: Element): number {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** Whether any mark is on the page. */
export const hasMarks = () => marked.some((el) => el.isConnected);

/** F8 and Shift+F8: the next or previous change below or above the top of the page, round the ends. */
export function nextChange(dir: 1 | -1): boolean {
  const live = marked.filter((el) => el.isConnected);
  if (!live.length) return false;
  const line = scroller.scrollTop + 60;
  const tops = live.map(topOf);
  let i = dir > 0 ? tops.findIndex((t) => t > line + 4) : tops.map((t, k) => (t < line - 4 ? k : -1)).filter((k) => k >= 0).pop() ?? -1;
  if (i < 0) i = dir > 0 ? 0 : live.length - 1;
  const el = live[i];
  scroller.scrollTo({ top: Math.max(0, tops[i] - 60), behavior: 'smooth' });
  el.classList.remove('mk-flash');
  void el.offsetWidth;
  el.classList.add('mk-flash');
  return true;
}

/** Ticks on the ruler where the marks are. Redrawn when the page's height changes. */
let tickHeight = -1;
export function syncTicks(force = false) {
  const h = scroller.scrollHeight;
  if (!force && h === tickHeight) return;
  tickHeight = h;
  const ruler = $('ruler');
  ruler.querySelectorAll('.tk:not(.hit)').forEach((t) => t.remove());
  const live = marked.filter((el) => el.isConnected);
  if (!live.length || !h) return;
  const frag = document.createDocumentFragment();
  for (const el of live) {
    const tk = document.createElement('div');
    tk.className = `tk ${el.dataset.mk}`;
    tk.style.top = `${Math.min(97, (topOf(el) / h) * 100)}%`;
    frag.append(tk);
  }
  ruler.append(frag);
}

/** For each heading, the kind of change in its section (up to the next heading in the list), if any: one kind alone
 * keeps its color; a mix shows as changed. */
export function sectionKinds(heads: HTMLElement[]): (MarkKind | null)[] {
  const out: (MarkKind | null)[] = heads.map(() => null);
  let h = -1;
  // Walk the document once: headings and marks in page order.
  const order = Array.from(docEl.querySelectorAll<HTMLElement>('h1, h2, h3, [data-mk]'));
  for (const el of order) {
    const hi = heads.indexOf(el);
    if (hi >= 0) h = hi;
    const kind = el.dataset.mk as MarkKind | undefined;
    if (!kind || h < 0) continue;
    out[h] = out[h] && out[h] !== kind ? 'chg' : kind;
  }
  return out;
}
