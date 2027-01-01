// Find (Ctrl+F): a bar over the page with the count, Match case and Whole word, and up and down. Every hit is tinted,
// the current one solid, and the ruler marks where the others are. Enter and Shift+Enter (or F3 and Shift+F3) step
// through them. A hit may cross bold, code, or a link inside one block, but never runs from one block into the next.
import { $, toast } from './dom.js';
import { prefs, savePrefs } from './prefs.js';

const app = $('app');
const docEl = $('doc');
const scroller = $('scroller');
const input = $<HTMLInputElement>('find-in');

/** At most this many hits are marked; the count then says "1,000+". */
const MAX_HITS = 1000;
/** Visor's own decoration, struck words of a review mark, and removed-block dividers are not searched. */
const SKIP = '.anchor, .code-head, svg, del.w, .gone, .gone-tr, .box, .fm-head, .footnote-backref';
/** The blocks a hit stays inside. */
const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, dt, dd, summary, details, figcaption, blockquote, .ct, div, article';

/** Each hit is one or more <mark>s (one per text node it covers), in page order. */
let hits: HTMLElement[][] = [];
let cur = -1;
/** The current hit's place in the document, kept so a redraw (a live reload) lands on the hit nearest it. */
let curTop = -1;

export const findOpen = () => app.classList.contains('s-find');

function topOf(el: Element): number {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

export function openFind() {
  if (app.classList.contains('s-start')) return;
  // Find marks its hits in the page, which is the text being edited.
  if (app.classList.contains('s-editing')) return toast('Find is off while you edit (Esc to stop editing)');
  const was = findOpen();
  app.classList.add('s-find');
  const sel = window.getSelection()?.toString().trim() ?? '';
  if (sel && !sel.includes('\n') && sel.length <= 120 && docEl.contains(window.getSelection()!.anchorNode)) input.value = sel;
  input.focus();
  input.select();
  if (!was || sel) run(true);
}

export function closeFind() {
  if (!findOpen()) return;
  app.classList.remove('s-find');
  // A search typed just before Esc must not mark the page after it closed.
  clearTimeout(typeTimer);
  stale = false;
  clear();
  syncHitTicks(true);
  scroller.focus({ preventScroll: true });
}

function clear() {
  const parents = new Set<Node>();
  for (const marks of hits) {
    for (const m of marks) {
      if (!m.isConnected) continue;
      const parent = m.parentNode!;
      m.replaceWith(...Array.from(m.childNodes));
      parents.add(parent);
    }
  }
  // Join the split text back, so the review's word tints and the next search see whole text nodes.
  parents.forEach((p) => p.normalize());
  hits = [];
  cur = -1;
}

function pattern(q: string): RegExp {
  const body = q
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  const word = prefs.findWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body;
  return new RegExp(word, prefs.findCase ? 'gu' : 'giu');
}

/** The page's searchable text nodes, with their text joined; a block boundary is a character no query matches. */
function collect(): { nodes: Text[]; starts: number[]; text: string } {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  let block: Element | null = null;
  const walker = document.createTreeWalker(docEl, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      const el = n as Element;
      if (el.matches(SKIP) || el.hasAttribute('hidden')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (!t.data) continue;
    const b = t.parentElement!.closest(BLOCK);
    if (b !== block) {
      text += '\u0000';
      block = b;
    }
    nodes.push(t);
    starts.push(text.length);
    text += t.data;
  }
  return { nodes, starts, text };
}

/** The search stopped at `MAX_HITS` (the count says "+"). */
let capped = false;
/** Typed since the last search: the next Enter or F3 searches first. */
let stale = false;
let typeTimer = 0;

/** Searches the page again. `scroll` brings the current hit into view (typing does; a redraw does not). */
function run(scroll: boolean) {
  clearTimeout(typeTimer);
  stale = false;
  const keepTop = cur >= 0 && hits[cur]?.[0]?.isConnected ? topOf(hits[cur][0]) : curTop;
  clear();
  const q = input.value;
  if (!q.trim()) {
    capped = false;
    count();
    syncHitTicks(true);
    return;
  }
  const { nodes, starts, text } = collect();
  const re = pattern(q);
  const found: [number, number][] = [];
  capped = false;
  for (const m of text.matchAll(re)) {
    if (!m[0].length) break;
    if (found.length >= MAX_HITS) {
      capped = true;
      break;
    }
    found.push([m.index!, m.index! + m[0].length]);
  }
  // Pieces per text node: [start, end, hit] in node offsets.
  const pieces = new Map<number, [number, number, number][]>();
  let ni = 0;
  found.forEach(([a, b], h) => {
    while (ni < nodes.length - 1 && starts[ni + 1] <= a) ni++;
    for (let k = ni; k < nodes.length && starts[k] < b; k++) {
      const s = Math.max(a, starts[k]) - starts[k];
      const e = Math.min(b, starts[k] + nodes[k].data.length) - starts[k];
      if (e > s) (pieces.get(k) ?? pieces.set(k, []).get(k)!).push([s, e, h]);
    }
  });
  hits = found.map(() => []);
  for (const [k, list] of pieces) {
    const node = nodes[k];
    // From the end backwards, so the earlier offsets in this node stay good.
    for (let i = list.length - 1; i >= 0; i--) {
      const [s, e, h] = list[i];
      node.splitText(e);
      const mid = node.splitText(s);
      const mark = document.createElement('mark');
      mark.className = 'hit';
      mid.replaceWith(mark);
      mark.append(mid);
      hits[h].push(mark);
    }
  }
  // A hit across text nodes collected its marks from the last node back: put them in page order.
  for (const h of hits) if (h.length > 1) h.sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  hits = hits.filter((h) => h.length);
  if (!hits.length) {
    count();
    syncHitTicks(true);
    return;
  }
  // The hit nearest the place the last one was (or the top of the view): the first at or below it.
  const from = keepTop >= 0 ? keepTop - 2 : scroller.scrollTop;
  const tops = hits.map((h) => topOf(h[0]));
  let i = tops.findIndex((t) => t >= from);
  if (i < 0) i = keepTop >= 0 ? hits.length - 1 : 0;
  select(i, scroll);
}

function select(i: number, scroll: boolean) {
  if (!hits.length) return;
  cur = (i + hits.length) % hits.length;
  hits.forEach((h, k) => h.forEach((m) => m.classList.toggle('cur', k === cur)));
  const first = hits[cur][0];
  // A hit inside a closed <details> opens it, as browsers do.
  for (let d = first.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
  if (scroll) {
    const t = topOf(first);
    const view = scroller.scrollTop;
    const bar = app.classList.contains('s-review') ? 130 : 70;
    if (t < view + bar || t > view + scroller.clientHeight - 60) scroller.scrollTo({ top: Math.max(0, t - scroller.clientHeight / 3) });
  }
  curTop = topOf(first);
  count();
  syncHitTicks(true);
}

function count() {
  const c = $('find-count');
  const q = input.value.trim();
  c.classList.toggle('none', !!q && !hits.length);
  c.textContent = !q ? '' : !hits.length ? 'No results' : `${cur + 1} of ${hits.length.toLocaleString()}${capped ? '+' : ''}`;
}

/** Enter, Shift+Enter, F3, and the arrows: the next or previous hit, round the ends. */
export function step(dir: 1 | -1) {
  if (!findOpen()) return openFind();
  if (stale || !hits.length || !hits[0][0].isConnected) return run(true);
  select(cur + dir, true);
}

/** After the page is redrawn (a tab switch, a live reload, Mark as read), the hits are marked again. */
export function refreshFind(sameFile: boolean) {
  if (!findOpen()) return;
  if (!sameFile) curTop = -1;
  hits = [];
  cur = -1;
  run(false);
}

/** Ticks on the ruler where the hits are, one per few pixels. */
let tickHeight = -1;
export function syncHitTicks(force = false) {
  const h = scroller.scrollHeight;
  if (!force && h === tickHeight) return;
  tickHeight = h;
  const ruler = $('ruler');
  ruler.querySelectorAll('.tk.hit').forEach((t) => t.remove());
  if (!hits.length || !h || !hits[0][0].isConnected) return;
  const frag = document.createDocumentFragment();
  const used = new Set<number>();
  hits.forEach((marks, k) => {
    const pct = Math.min(97.5, (topOf(marks[0]) / h) * 100);
    const bin = Math.round(pct * 3);
    if (used.has(bin) && k !== cur) return;
    used.add(bin);
    const tk = document.createElement('div');
    tk.className = `tk hit${k === cur ? ' cur' : ''}`;
    tk.style.top = `${pct}%`;
    frag.append(tk);
  });
  ruler.append(frag);
}

function syncOptions() {
  $('find-case').classList.toggle('on', prefs.findCase);
  $('find-word').classList.toggle('on', prefs.findWord);
}

export function wireFind() {
  syncOptions();
  input.addEventListener('input', () => {
    clearTimeout(typeTimer);
    curTop = -1;
    stale = true;
    typeTimer = window.setTimeout(() => run(true), 120);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      // Typed and not searched yet: search first.
      if (stale || !hits.length || !hits[0][0].isConnected) run(true);
      else select(cur + (e.shiftKey ? -1 : 1), true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeFind();
    }
  });
  const option = (key: 'findCase' | 'findWord') => () => {
    prefs[key] = !prefs[key];
    savePrefs();
    syncOptions();
    run(true);
    input.focus();
  };
  $('find-case').addEventListener('click', option('findCase'));
  $('find-word').addEventListener('click', option('findWord'));
  $('find-prev').addEventListener('click', () => step(-1));
  $('find-next').addEventListener('click', () => step(1));
  $('find-close').addEventListener('click', closeFind);
  $('b-find').addEventListener('click', () => (findOpen() ? closeFind() : openFind()));
}
