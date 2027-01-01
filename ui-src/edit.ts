// Inline editing: Edit (Ctrl+E) makes the page itself editable, looking just as it does for reading. Each block you
// can type in (a paragraph, a heading, a list item, a table cell, a fenced code block) knows its place in the file
// from comrak's data-sourcepos; a save turns only the blocks that changed back into Markdown (mdwrite.ts) and splices
// them into the file, so everything else stays byte for byte. The page is not drawn again after a save (that would lose
// Ctrl+Z): the places of the blocks are moved by the same edits instead. Keys and typing are in typing.ts.
import { type Doc, invoke } from './bridge.js';
import { $, toast } from './dom.js';
import { closeFind } from './find.js';
import { minutes, samePath } from './format.js';
import {
  applyEdits, blockLines, codeBlock, deleteLines, inlineMd, type InlineOpts, insertAfter, insertBefore, isNestedBlock,
  itemContent, itemLines, type JEdit, keepSpelling, type Kind, mapIndex, overlaps, prefixAt, reprefix, shape,
  type Shape, sortEdits, sourceOf, Src, toPositions, unitMd, usualMarkers,
} from './mdwrite.js';
import { hidePeek } from './peek.js';
import { anchorNow, refreshOutline, reload, show } from './reader.js';
import { dropTypedMarks, reviewSaved } from './review.js';
import { state, type Tab } from './tabs.js';
import { caretAt, closeLinkPrompt } from './typing.js';

const app = $('app');
const docEl = $('doc');

export interface Unit { el: HTMLElement; kind: Kind }
interface Session {
  tab: Tab;
  path: string;
  /** The body the blocks' data-sourcepos point into, and the version of the file it is (save_edit's base). */
  src: Src;
  version: string;
  markers: { strong: string; em: string };
  /** Block elements whose data-sourcepos is right. Elements the editor makes (it copies attributes when it splits a
   * block) are not in it, so they are new. */
  known: Set<HTMLElement>;
  /** Each block's Markdown as last saved (or as first drawn). */
  md0: WeakMap<HTMLElement, string>;
  /** Inline elements from the file: their Markdown as the file spells it, and their HTML then. */
  orig: WeakMap<Element, string>;
  html0: WeakMap<Element, string>;
  /** Task items' boxes as last saved. */
  checked: WeakMap<HTMLElement, boolean>;
  units: Unit[];
  dirty: boolean;
  conflict: boolean;
  /** Code blocks to color again once the caret is out of them, with their new highlighted HTML. */
  hi: Map<HTMLElement, string>;
}

let s: Session | null = null;
let timer = 0;
let saving: Promise<boolean> | null = null;
/** Edit is starting (edit_begin has not answered yet). */
let starting = false;
/** A block change is being written and drawn (rewrite): typing waits. */
let rewriting = false;

export const editing = () => !!s;
/** A block change is being written: what is typed meanwhile would be lost. */
export const busyRewriting = () => rewriting;
export const editingTab = (): Tab | null => s?.tab ?? null;
/** The body being edited (as last saved), for the block operations (editops.ts). */
export const editSrc = (): Src | null => s?.src ?? null;

// ---- What is a block you can type in
const INLINE = new Set(['STRONG', 'EM', 'CODE', 'A', 'IMG', 'DEL', 'SUP', 'SPAN', 'B', 'I', 'S', 'BR']);
const CONTAINERS = new Set(['UL', 'OL', 'BLOCKQUOTE', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR']);
const DECOR = '.anchor, .copy-section, .box, .footnote-ref, .footnote-backref, .img-missing, .code-head, .ct, input, button, svg';

export function kindOf(el: Element): Kind | null {
  const t = el.tagName;
  if (t === 'P') return el.closest('.fm') ? null : 'p';
  if (/^H[1-6]$/.test(t)) return 'h';
  if (t === 'TD' || t === 'TH') return 'cell';
  if (t === 'PRE') return 'code';
  // A loose item holds paragraphs, and they are the blocks.
  if (t === 'LI') return contentOf(el).querySelector(':scope > p') ? null : 'li';
  return null;
}
/** The block a node is in, if it is one you can type in. */
export function unitOf(n: Node | null): HTMLElement | null {
  let el: Element | null = n instanceof Element ? n : n?.parentElement ?? null;
  for (; el && el !== docEl && docEl.contains(el); el = el.parentElement) {
    if (kindOf(el) && (el as HTMLElement).isContentEditable) return el as HTMLElement;
  }
  return null;
}
export function units(): Unit[] {
  const out: Unit[] = [];
  docEl.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6, li, td, th, pre').forEach((el) => {
    const kind = kindOf(el);
    if (kind && el.isContentEditable && (kind !== 'code' || s?.known.has(el))) out.push({ el, kind });
  });
  return out;
}

/** A block's place in the body: its own data-sourcepos, or for Visor's frames, the element they hold. */
export function rangeOf(el: Element): [number, number] | null {
  if (!s) return null;
  const own = el as HTMLElement;
  if (s.known.has(own)) return s.src.range(own.getAttribute('data-sourcepos'));
  const inner = el.matches('div.code') ? el.querySelector(':scope > pre') : el.matches('div.table') ? el.querySelector(':scope > table') : null;
  return inner ? rangeOf(inner) : null;
}
export function shapeOf(el: HTMLElement, kind: Kind): Shape | null {
  if (!s) return null;
  const r = rangeOf(el);
  if (!r) return null;
  if (kind !== 'li') return shape(s.src, kind, r);
  const nested = Array.from(contentOf(el).children).find(isNestedBlock);
  const nr = nested ? rangeOf(nested) : null;
  if (nested && !nr) return null;
  return shape(s.src, 'li', r, { nestedAt: nr?.[0] ?? null, task: el.classList.contains('task') });
}
/** Where a list item's own text lives (its task frame, or the item). */
export const contentOf = (li: Element) => itemContent(li) as HTMLElement;
export const hasNested = (li: Element) => Array.from(contentOf(li).children).some(isNestedBlock);

// ---- A block's Markdown now
const letters = (x: string) => x.replace(/[^\p{L}\p{N}]/gu, '');
/** Whether comrak's place for an inline element really holds it (a wrong one would write the wrong text back). */
function plausible(el: Element, md: string): boolean {
  const t = el.tagName;
  const ok =
    t === 'STRONG' || t === 'EM' ? /^[*_]/.test(md) && /[*_]$/.test(md)
    : t === 'DEL' ? md.startsWith('~')
    : t === 'CODE' ? md.startsWith('`') && md.endsWith('`')
    : t === 'A' ? /^[[<]/.test(md) || md === el.textContent
    : t === 'IMG' || el.classList.contains('img-missing') ? md.startsWith('![')
    : t === 'SUP' ? md.startsWith('[^')
    : false;
  return ok && !md.includes('\n\n') && letters(md).includes(letters(el.textContent || ''));
}
function opts(): InlineOpts {
  const sess = s!;
  return {
    ...sess.markers,
    verbatim: (n) => {
      const el = n as HTMLElement;
      if (el.classList?.contains('img-missing')) {
        // An image that could not be shown: as the file had it, else made again from its alt text and address.
        if (el.dataset.md) return el.dataset.md;
        const img = document.createElement('img');
        img.alt = el.dataset.alt ?? '';
        img.setAttribute('src', el.dataset.src ?? '');
        return inlineMd([img], sess.markers);
      }
      const md = sess.orig.get(el);
      if (md == null) return null;
      if (el.tagName === 'IMG') return md;
      return sess.html0.get(el) === el.innerHTML ? md : null;
    },
    original: (n) => sess.orig.get(n as Element) ?? null,
  };
}
const mdOf = (u: Unit) => unitMd(u.kind, u.el, opts());

// ---- Starting and stopping
/** Edit (Ctrl+E): starts editing the open tab, or stops (saving first). */
export async function toggleEdit() {
  if (starting) return;
  if (s) await finishEdit();
  else await startEdit();
}

export async function startEdit() {
  const t = state.shown;
  const d = t?.doc;
  if (!t || !d || t !== state.active || s || starting) return;
  let r: { doc: Doc; body: string };
  starting = true;
  try {
    r = await invoke<{ doc: Doc; body: string }>('edit_begin', { path: d.path });
  } catch (err) {
    toast(String(err));
    return;
  } finally {
    starting = false;
  }
  if (state.shown !== t || state.active !== t || s) {
    invoke('edit_end', { path: r.doc.path }).catch(() => {});
    return;
  }
  closeFind();
  hidePeek();
  t.doc = r.doc;
  t.stale = false;
  // Drawn as the file is now; the changes not read yet keep their marks, as bars only.
  show(t, r.doc, anchorNow(), true);
  begin(t, r.doc, r.body);
  placeCaret();
}

function begin(t: Tab, d: Doc, body: string) {
  const src = new Src(body);
  const sess: Session = {
    tab: t, path: d.path, src, version: d.version, markers: usualMarkers(src.body), known: new Set(), md0: new WeakMap(),
    orig: new WeakMap(), html0: new WeakMap(), checked: new WeakMap(), units: [], dirty: false, conflict: false, hi: new Map(),
  };
  s = sess;
  // Inline elements keep their Markdown as the file spells it; their places are not needed after this.
  docEl.querySelectorAll<HTMLElement>('[data-sourcepos]').forEach((el) => {
    const inline = INLINE.has(el.tagName) || el.classList.contains('img-missing');
    if (!inline) {
      sess.known.add(el);
      return;
    }
    const r = src.range(el.getAttribute('data-sourcepos'));
    const md = r ? src.body.slice(r[0], r[1]) : '';
    if (r && plausible(el, md)) {
      sess.orig.set(el, md);
      sess.html0.set(el, el.innerHTML);
      if (el.tagName === 'IMG' || el.classList.contains('img-missing')) el.dataset.md = md;
    }
    el.removeAttribute('data-sourcepos');
  });
  docEl.setAttribute('contenteditable', 'true');
  docEl.spellcheck = false;
  prepare(docEl);
  document.execCommand('defaultParagraphSeparator', false, 'p');
  sess.units = units();
  for (const u of sess.units) sess.md0.set(u.el, mdOf(u));
  docEl.querySelectorAll<HTMLElement>('li.task').forEach((li) => sess.checked.set(li, li.classList.contains('done')));
  app.classList.add('s-editing');
  syncChrome();
}

/** Marks what cannot be typed in: Visor's own decoration, and blocks the file cannot take back as text. */
const off = (el: Element) => el.setAttribute('contenteditable', 'false');
function prepare(parent: Element) {
  for (const el of Array.from(parent.children)) prepareOne(el);
}
function prepareOne(el: Element) {
  const t = el.tagName;
  const inline = (x: Element) => x.querySelectorAll(DECOR).forEach(off);
  if (el.matches(DECOR)) off(el);
  else if (t === 'P' || /^H[1-6]$/.test(t) || t === 'TD' || t === 'TH') {
    const kind = kindOf(el);
    if (kind && shapeOf(el as HTMLElement, kind)) inline(el);
    else off(el);
  } else if (CONTAINERS.has(t) || el.matches('div.table, div.callout')) prepare(el);
  else if (el.matches('div.code')) {
    const pre = el.querySelector<HTMLElement>(':scope > pre');
    // Indented code has no fences to keep it apart: it is left as it is.
    if (!pre || !shapeOf(pre, 'code')?.fence) off(el);
    else el.querySelectorAll(':scope > .code-head').forEach(off);
  } else if (t === 'LI') {
    const content = contentOf(el);
    if (content !== el) for (const k of Array.from(el.children)) if (k !== content) off(k);
    if (!kindOf(el)) return prepare(content);
    if (!shapeOf(el as HTMLElement, 'li')) return off(el);
    for (const k of Array.from(content.children)) {
      if (isNestedBlock(k)) prepareOne(k);
      else if (k.matches(DECOR)) off(k);
      else inline(k);
    }
  } else off(el);
}

/** The caret goes where the reader is: the selection they made, else the start of the first block on screen. */
function placeCaret() {
  docEl.focus({ preventScroll: true });
  const sel = getSelection();
  if (sel && sel.rangeCount && unitOf(sel.anchorNode)) return;
  const scroller = $('scroller');
  const top = scroller.getBoundingClientRect().top;
  const first = s?.units.find((u) => u.el.getBoundingClientRect().bottom > top + 8);
  if (first) caretAt(first.el, false);
}

/** Stops editing, saving first. False when the save failed (the bar then says why, and editing goes on). `redraw`:
 * draw the file again for reading (not when another file is about to take the page). */
export async function finishEdit(redraw = true): Promise<boolean> {
  const sess = s;
  if (!sess) return true;
  clearTimeout(timer);
  if (!(await saveNow())) return false;
  if (s !== sess) return true;
  end(sess);
  if (redraw && state.shown === sess.tab && sess.tab.doc) show(sess.tab, sess.tab.doc, anchorNow());
  return true;
}

/** Saves what is not saved yet (closing the window): true when nothing is left unsaved. */
export async function saveEdits(): Promise<boolean> {
  if (!s) return true;
  clearTimeout(timer);
  return saveNow();
}

function end(sess: Session) {
  if (s !== sess) return;
  s = null;
  clearTimeout(timer);
  invoke('edit_end', { path: sess.path }).catch(() => {});
  docEl.removeAttribute('contenteditable');
  app.classList.remove('s-editing', 's-conflict');
  closeLinkPrompt();
  syncChrome();
}

/** Drops the edits not saved yet, and shows the file as it is on disk ("Take theirs", "Discard my edits"). */
export async function dropEdits() {
  const sess = s;
  if (!sess) return;
  end(sess);
  sess.tab.stale = true;
  await reload(false);
}

// ---- The button, the status bar, and the bar for a save that could not happen
function syncChrome() {
  const b = $('b-edit');
  b.classList.toggle('on', !!s);
  $('b-edit-t').textContent = s ? 'Done' : 'Edit';
  b.querySelector('use')!.setAttribute('href', s ? '#i-check' : '#i-pencil');
  b.dataset.tip = s ? 'Stop editing (Esc): saves first' : 'Edit this file here (Ctrl+E)';
  $('st-edit').hidden = !s;
  $('st-edit').textContent = 'Editing';
}

type Trouble = { kind: 'conflict' } | { kind: 'gone' } | { kind: 'failed'; why: string };
function showBar(t: Trouble) {
  app.classList.add('s-conflict');
  const conflict = t.kind === 'conflict';
  const gone = t.kind === 'gone';
  $('eb-title').textContent = conflict
    ? 'This file changed on disk while you were editing it'
    : gone ? 'This file was moved or deleted while you were editing it' : 'Your edits are not saved';
  $('eb-sub').textContent = conflict
    ? 'Keep mine writes your version over it. Take theirs drops your edits and shows the file as it is now.'
    : gone ? 'Keep mine writes your version where it was. Discard drops your edits.' : (t as { why: string }).why;
  $('eb-mine').hidden = !(conflict || gone);
  $('eb-theirs').hidden = !conflict;
  $('eb-retry').hidden = conflict || gone;
  $('eb-drop').hidden = conflict;
  $('st-edit').textContent = 'Editing · Not saved';
}
function hideBar() {
  app.classList.remove('s-conflict');
  if (s) $('st-edit').textContent = 'Editing';
}

/** The file was saved by someone else while this tab is being edited. */
export async function diskChanged(path: string) {
  const sess = s;
  if (!sess || !samePath(sess.path, path)) return;
  // Visor's own save may be the one being reported: wait for it, and compare with what it wrote.
  while (saving) await saving.catch(() => {});
  if (s !== sess) return;
  if (await invoke<boolean>('disk_matches', { path: sess.path, version: sess.version }).catch(() => true)) return;
  if (s !== sess) return;
  if (!sess.dirty && !hasChanges()) {
    // Nothing of yours to lose: edit the new version instead.
    const keep = anchorNow();
    end(sess);
    try {
      const r = await invoke<{ doc: Doc; body: string }>('edit_begin', { path: sess.path });
      if (state.shown !== sess.tab || s) return;
      sess.tab.doc = r.doc;
      show(sess.tab, r.doc, keep, true);
      begin(sess.tab, r.doc, r.body);
      toast('The file changed on disk: editing the new version');
    } catch (err) {
      toast(String(err));
    }
    return;
  }
  sess.conflict = true;
  showBar({ kind: 'conflict' });
}

/** The body the page would write now (the last save with the edits since), or null when it cannot be worked out. */
export function pageBody(): string | null {
  if (!s) return null;
  try {
    return applyEdits(s.src.body, build().edits);
  } catch {
    return null;
  }
}

/** A change Visor makes to the source itself (a block made a heading, a row added to a table): what is typed is saved
 * first, then `make` gives the edits against the body as saved (or a reason it cannot), they are written through the
 * same guarded save, and the page is drawn again from the file as written, still editing. Returns the body before and
 * after, or null when nothing was written. */
export async function rewrite(make: (src: Src) => JEdit[] | string | null): Promise<{ before: string; after: string } | null> {
  const sess = s;
  if (!sess || rewriting) return null;
  // Nothing typed meanwhile would survive the redraw, so typing waits (beforeinput) until the page is drawn again.
  rewriting = true;
  try {
    return await rewriteNow(sess, make);
  } finally {
    rewriting = false;
  }
}
async function rewriteNow(sess: Session, make: (src: Src) => JEdit[] | string | null): Promise<{ before: string; after: string } | null> {
  if (!(await saveNow()) || s !== sess || sess.conflict) return null;
  // The save lock is held while the change is written and drawn: an autosave, Ctrl+S, or Esc waits for it.
  while (saving) await saving.catch(() => {});
  if (s !== sess) return null;
  clearTimeout(timer);
  let release: (ok: boolean) => void = () => {};
  saving = new Promise<boolean>((r) => (release = r));
  try {
    return await writeChange(sess, make);
  } finally {
    saving = null;
    release(true);
  }
}
async function writeChange(sess: Session, make: (src: Src) => JEdit[] | string | null): Promise<{ before: string; after: string } | null> {
  const made = make(sess.src);
  if (made == null || (Array.isArray(made) && !made.length)) return null;
  if (typeof made === 'string') {
    toast(made);
    return null;
  }
  if (overlaps(made)) {
    toast('Two changes overlap in the file');
    return null;
  }
  const fence = /^(---|\+\+\+)[ \t]*(\n|$)/;
  if (!sess.tab.doc?.frontMatter.length && !fence.test(sess.src.body) && fence.test(applyEdits(sess.src.body, made))) {
    toast('That change would make the file start with a --- line, which reads as front matter');
    return null;
  }
  const before = sess.src.body;
  let res: { doc: Doc; body: string; wrote: boolean };
  try {
    res = await invoke('save_edit', { path: sess.path, base: sess.version, edits: toPositions(sess.src, made), force: false });
  } catch (err) {
    const why = String(err);
    if (why.startsWith('conflict')) {
      sess.conflict = true;
      showBar({ kind: 'conflict' });
    } else if (why.startsWith('gone')) showBar({ kind: 'gone' });
    else showBar({ kind: 'failed', why });
    return null;
  }
  if (s !== sess) return null;
  hideBar();
  // Drawn again from the file as written, and edited from there (the app keeps the text it wrote as the one being
  // edited, so no edit_end here).
  const keep = anchorNow();
  s = null;
  sess.tab.doc = res.doc;
  show(sess.tab, res.doc, keep, true);
  begin(sess.tab, res.doc, res.body);
  docEl.focus({ preventScroll: true });
  // As the page's source holds it (LF line breaks), so an undo can compare it with pageBody() in a CRLF file too.
  const now = editSrc();
  return { before, after: now ? now.body : res.body };
}

function hasChanges(): boolean {
  if (!s) return false;
  try {
    return build().edits.length > 0;
  } catch {
    return true;
  }
}

// ---- Saving
/** "Keep mine": this version goes over the one on disk. */
export async function keepMine() {
  if (!s) return;
  s.conflict = false;
  if (await saveNow(true)) toast('Saved your version over the one on disk');
}
export function markDirty() {
  if (!s) return;
  s.dirty = true;
  dropTypedMarks();
  clearTimeout(timer);
  timer = window.setTimeout(() => void saveNow(), 1500);
}

/** Saves now (Ctrl+S, leaving, after a pause in typing). One save at a time; true when nothing is left unsaved. */
export async function saveNow(force = false): Promise<boolean> {
  while (saving) await saving.catch(() => {});
  if (!s) return true;
  clearTimeout(timer);
  saving = doSave(force).finally(() => (saving = null));
  return saving;
}

interface Placed { el: HTMLElement; edit: JEdit; from: number; to: number }
interface Plan {
  edits: JEdit[];
  snaps: Map<HTMLElement, string>;
  units: Unit[];
  placed: Placed[];
  /** Blocks emptied out: their lines go, and they count as new from then on. */
  emptied: HTMLElement[];
  removed: HTMLElement[];
  toggled: [HTMLElement, boolean][];
  code: HTMLElement[];
  lost: number;
}

/** The edits that bring the file to what the page shows. */
function build(): Plan {
  const sess = s!;
  const src = sess.src;
  const plan: Plan = { edits: [], snaps: new Map(), units: units(), placed: [], emptied: [], removed: [], toggled: [], code: [], lost: 0 };
  const now = new Set(plan.units.map((u) => u.el));
  for (const u of plan.units) plan.snaps.set(u.el, mdOf(u));

  // Blocks that changed.
  for (const u of plan.units) {
    if (!sess.known.has(u.el)) continue;
    const md1 = plan.snaps.get(u.el)!;
    const md0 = sess.md0.get(u.el);
    if (md1 === md0) continue;
    const sh = shapeOf(u.el, u.kind);
    if (!sh) {
      plan.lost++;
      continue;
    }
    if (md1 === '' && (u.kind === 'p' || u.kind === 'h' || (u.kind === 'li' && !hasNested(u.el)))) {
      plan.edits.push(deleteLines(src, sh.outer));
      plan.emptied.push(u.el);
      continue;
    }
    if (u.kind === 'code') {
      plan.edits.push({ a: sh.inner[0], b: sh.inner[1], text: codeBlock(sh, md1) });
      plan.code.push(u.el);
      continue;
    }
    const text = md0 == null ? md1 : keepSpelling(sourceOf(src, sh), md0, md1);
    plan.edits.push({ a: sh.inner[0], b: sh.inner[1], text: reprefix(text, sh.cont) });
  }

  // Task boxes ticked or cleared.
  docEl.querySelectorAll<HTMLElement>('li.task').forEach((li) => {
    if (!sess.known.has(li) || !sess.checked.has(li)) return;
    const on = li.classList.contains('done');
    if (on === sess.checked.get(li)) return;
    const box = shapeOf(li, 'li')?.item?.box;
    if (box == null) return void plan.lost++;
    plan.edits.push({ a: box, b: box + 1, text: on ? 'x' : ' ' });
    plan.toggled.push([li, on]);
  });

  // Blocks taken out (joined into the one before, or deleted empty). One inside another goes with it.
  const dels: JEdit[] = [];
  for (const u of sess.units) {
    if (now.has(u.el) || !sess.known.has(u.el) || docEl.contains(u.el)) continue;
    const r = rangeOf(u.el);
    plan.removed.push(u.el);
    if (r) dels.push(deleteLines(src, r));
  }
  for (const d of dels) if (!dels.some((o) => o !== d && o.a <= d.a && d.b <= o.b && (o.a < d.a || d.b < o.b))) plan.edits.push(d);

  // New blocks: after the block before them (or before the one after them), in order.
  const groups = new Map<Element, Group>();
  const where = new Map<Element, Element>();
  for (const u of plan.units) {
    if (sess.known.has(u.el)) continue;
    const md = plan.snaps.get(u.el)!;
    if (md === '' || u.kind === 'cell' || u.kind === 'code') continue;
    if (!placeNew(u, md, plan, groups, where)) plan.lost++;
  }
  for (const g of groups.values()) if (g.edit.text.includes('\u0000')) g.edit.text = g.edit.text.replace('\u0000', g.lines.join('\n'));
  if (overlaps(plan.edits)) throw new Error('Two changes overlap in the file');
  // A file that starts with --- (or +++) is read as front matter: a change must not make one out of a rule.
  const fence = /^(---|\+\+\+)[ \t]*(\n|$)/;
  if (plan.edits.length && !sess.tab.doc?.frontMatter.length && !fence.test(src.body) && fence.test(applyEdits(src.body, plan.edits))) {
    throw new Error('That change would make the file start with a --- line, which reads as front matter');
  }
  return plan;
}

interface Group { edit: JEdit; lines: string[]; items: number; para: boolean; prefix: string; sh: Shape | null }

function placeNew(u: Unit, md: string, plan: Plan, groups: Map<Element, Group>, where: Map<Element, Element>): boolean {
  const sess = s!;
  const src = sess.src;
  const isItem = u.kind === 'li';
  const task = u.el.classList.contains('task') ? u.el.classList.contains('done') : null;
  const linesFor = (sh: Shape | null, k: number, prefix: string): { lines: string[]; lead: number } | null => {
    if (!isItem) return { lines: blockLines(lineMd(u, md), prefix), lead: prefix.length };
    if (!sh?.item) return null;
    return { lines: itemLines(sh.item, k, md, task), lead: sh.item.indent.length };
  };
  const add = (g: Group, key: Element): boolean => {
    const one = linesFor(g.sh, ++g.items, g.prefix);
    if (!one) return false;
    // Paragraphs in a group are kept apart by a blank line.
    if (g.lines.length && g.para) g.lines.push(g.prefix.trimEnd());
    const lead = g.edit.text.indexOf('\u0000');
    const before = g.lines.length ? g.lines.join('\n').length + 1 : 0;
    g.lines.push(...one.lines);
    plan.placed.push({ el: u.el, edit: g.edit, from: lead + before + one.lead, to: lead + before + one.lines.join('\n').length });
    where.set(u.el, key);
    return true;
  };
  const fits = (x: Element) => isItem === (x.tagName === 'LI');
  // An empty new block beside it is passed over (it is not written until it has text).
  const passOver = (x: Element) => !!kindOf(x) && !sess.known.has(x as HTMLElement) && !where.has(x) && !(plan.snaps.get(x as HTMLElement) ?? '');
  // After the nearest block before it that has a place (or a new one placed in this save).
  for (let x = u.el.previousElementSibling; x; x = x.previousElementSibling) {
    const key = where.get(x);
    if (key) return add(groups.get(key)!, key);
    if (passOver(x)) continue;
    const r = rangeOf(x);
    if (!r || !fits(x)) break;
    const prefix = isItem ? '' : prefixAt(src, r[0]);
    const g: Group = { edit: insertAfter(src, r[1], ['\u0000'], !isItem, prefix), lines: [], items: 0, para: !isItem, prefix, sh: isItem ? shapeOf(x as HTMLElement, 'li') : null };
    groups.set(x, g);
    plan.edits.push(g.edit);
    return add(g, x);
  }
  // Else before the block after it.
  for (let x = u.el.nextElementSibling; x; x = x.nextElementSibling) {
    if (passOver(x)) continue;
    const r = rangeOf(x);
    if (!r || !fits(x)) return false;
    const prefix = isItem ? '' : prefixAt(src, r[0]);
    const one = linesFor(isItem ? shapeOf(x as HTMLElement, 'li') : null, 0, prefix);
    const e = one && insertBefore(src, r[0], one.lines, !isItem, prefix);
    if (!one || !e) return false;
    plan.edits.push(e);
    plan.placed.push({ el: u.el, edit: e, from: one.lead, to: one.lines.join('\n').length });
    where.set(u.el, u.el);
    groups.set(u.el, { edit: e, lines: one.lines, items: 0, para: false, prefix, sh: null });
    return true;
  }
  return false;
}

/** A new block's first line: a heading's #s, the text of a paragraph. */
function lineMd(u: Unit, md: string): string {
  return u.kind === 'h' ? `${'#'.repeat(Number(u.el.tagName[1]))} ${md}` : md;
}

async function doSave(force: boolean): Promise<boolean> {
  const sess = s;
  if (!sess) return true;
  if (sess.conflict && !force) {
    showBar({ kind: 'conflict' });
    return false;
  }
  let plan: Plan;
  try {
    plan = build();
  } catch (err) {
    showBar({ kind: 'failed', why: `${(err as Error).message}. Undo the last change (Ctrl+Z), or discard your edits.` });
    return false;
  }
  sess.dirty = false;
  if (!plan.edits.length && !force) {
    after(sess, plan, null);
    return plan.lost === 0 || lostBar(plan);
  }
  let res: { doc: Doc; body: string; wrote: boolean };
  try {
    res = await invoke('save_edit', { path: sess.path, base: sess.version, edits: toPositions(sess.src, plan.edits), force });
  } catch (err) {
    sess.dirty = true;
    const why = String(err);
    if (why.startsWith('conflict')) {
      sess.conflict = true;
      showBar({ kind: 'conflict' });
    } else if (why.startsWith('gone')) showBar({ kind: 'gone' });
    else showBar({ kind: 'failed', why });
    return false;
  }
  if (s !== sess) return true;
  sess.conflict = false;
  hideBar();
  after(sess, plan, res);
  return plan.lost === 0 || lostBar(plan);
}

function lostBar(plan: Plan): boolean {
  showBar({ kind: 'failed', why: `${plan.lost === 1 ? 'One change' : `${plan.lost} changes`} could not be placed in the file. Undo it (Ctrl+Z), or discard your edits.` });
  return false;
}

/** After a save: the blocks' places follow the edits, so the next save starts from the file as written. */
function after(sess: Session, plan: Plan, res: { doc: Doc; body: string; wrote: boolean } | null) {
  for (const [el, md] of plan.snaps) sess.md0.set(el, md);
  sess.units = plan.units;
  if (!res) return;
  const old = sess.src;
  const src = new Src(res.body);
  if (applyEdits(old.body, plan.edits) !== src.body) {
    // The page and the file disagree: draw the file as written and go on editing that (the app keeps the text it
    // wrote as the one being edited, so no edit_end here).
    const keep = anchorNow();
    s = null;
    sess.tab.doc = res.doc;
    show(sess.tab, res.doc, keep, true);
    begin(sess.tab, res.doc, res.body);
    toast('Drawn again from the file as saved');
    return;
  }
  const edits = plan.edits;
  for (const el of plan.emptied) sess.known.delete(el);
  for (const el of plan.removed) {
    sess.known.delete(el);
    el.removeAttribute('data-sourcepos');
  }
  // Every block with a place follows the edits, those taken off the page since the build too (joined into another
  // while this save ran): the next save finds them gone and takes their lines out.
  for (const el of sess.known) {
    const r = old.range(el.getAttribute('data-sourcepos'));
    if (!r) continue;
    const a = mapIndex(edits, r[0]);
    const b = Math.max(a, mapIndex(edits, r[1], true));
    el.setAttribute('data-sourcepos', src.sourcepos(a, b));
  }
  docEl.querySelectorAll<HTMLElement>('[data-sourcepos]').forEach((el) => {
    if (!sess.known.has(el)) el.removeAttribute('data-sourcepos');
  });
  // Blocks off the page that no unit list holds any more (a list emptied out, say) are dropped: an undo that brings
  // one back makes it new.
  const listed = new Set(plan.units.map((u) => u.el));
  for (const el of Array.from(sess.known)) {
    if (!docEl.contains(el) && !listed.has(el)) {
      sess.known.delete(el);
      el.removeAttribute('data-sourcepos');
    }
  }
  for (const el of plan.emptied) el.removeAttribute('data-sourcepos');
  // New blocks: where their lines went.
  let at = 0;
  const starts = new Map<JEdit, number>();
  for (const e of sortEdits(edits)) {
    starts.set(e, e.a + at);
    at += e.text.length - (e.b - e.a);
  }
  for (const p of plan.placed) {
    const base = starts.get(p.edit)!;
    const a = base + p.from;
    const b = base + p.to;
    p.el.setAttribute('data-sourcepos', src.sourcepos(a, b));
    sess.known.add(p.el);
    if (p.el.classList.contains('task')) sess.checked.set(p.el, p.el.classList.contains('done'));
    // The list (or quote) around it now reaches it.
    for (let up = p.el.parentElement; up && up !== docEl; up = up.parentElement) {
      if (!sess.known.has(up)) continue;
      const r = src.range(up.getAttribute('data-sourcepos'));
      if (r && (a < r[0] || b > r[1])) up.setAttribute('data-sourcepos', src.sourcepos(Math.min(a, r[0]), Math.max(b, r[1])));
    }
  }
  for (const [li, on] of plan.toggled) sess.checked.set(li, on);
  sess.src = src;
  sess.version = res.doc.version;
  sess.tab.doc = res.doc;
  reviewSaved(res.doc, sess.tab.showMarks);
  $('st-words').textContent = `${res.doc.words.toLocaleString()} words · ${minutes(res.doc.words)} min`;
  if (plan.code.length) recolor(plan.code, res.doc.html, src);
  refreshOutline();
}

/** Edited code blocks take the colors of the file as written, once the caret is out of them. */
function recolor(pres: HTMLElement[], html: string, src: Src) {
  const sess = s;
  if (!sess) return;
  const page = new DOMParser().parseFromString(html, 'text/html');
  for (const pre of pres) {
    const r = src.range(pre.getAttribute('data-sourcepos'));
    if (!r) continue;
    const fresh = Array.from(page.querySelectorAll('pre[data-sourcepos]')).find((p) => {
      const q = src.range(p.getAttribute('data-sourcepos'));
      return q && q[0] === r[0] && q[1] === r[1];
    });
    if (fresh) sess.hi.set(pre, fresh.innerHTML);
  }
  recolorIdle();
}
export function recolorIdle() {
  const sess = s;
  if (!sess || !sess.hi.size) return;
  const sel = getSelection();
  for (const [pre, html] of sess.hi) {
    if (!pre.isConnected) {
      sess.hi.delete(pre);
      continue;
    }
    if (sel && sel.rangeCount && (pre.contains(sel.anchorNode) || pre.contains(sel.focusNode))) continue;
    sess.hi.delete(pre);
    // Only while it still says what was saved (typed in since: it is colored after the next save).
    if (unitMd('code', pre, opts()) === sess.md0.get(pre)) pre.innerHTML = html;
  }
}
