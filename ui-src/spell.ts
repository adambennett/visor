// Spell check: red wavy lines under the words the dictionary does not know, while editing (or always, by Settings).
// The words are marked with the CSS Custom Highlight API (::highlight(spell) in reader.css), so the page's text is
// never wrapped, split, or changed: editing and saving see exactly the elements they would without it.
//
// The dictionary lives in the app (visor-core's spell.rs: Hunspell's en_US and en_GB through spellbook, plus the
// reader's own %LOCALAPPDATA%\Visor\dictionary.txt). The page picks the words worth asking about (spellwords.ts skips
// names, paths, keys, and capitals; this skips code, code blocks, links, and Visor's own decoration), remembers each
// answer, and asks only about words it has not seen. A change to the page is checked again once typing pauses.
//
// WebView2's own checker is not used: it shows its suggestions only in the browser's right-click menu, which Visor
// replaces with its own (ctxmenu.ts), and it would check code too.
import { invoke } from './bridge.js';
import { $, toast } from './dom.js';
import { editing } from './edit.js';
import { caretToPoint, pickEdit } from './editops.js';
import { closeMenu, type MenuEntry, menuUnder, openMenu } from './menu.js';
import { prefs } from './prefs.js';
import { setPref } from './settings.js';
import { wordsOf } from './spellwords.js';
import { state } from './tabs.js';

const app = $('app');
const docEl = $('doc');
const scroller = $('scroller');

/** Text inside these is never checked: code, links, and what Visor draws around the text. */
const SKIP = [
  'code', 'pre', 'kbd', 'samp', 'var', 'a', '.code', '.math', '.fm', '.anchor', '.copy-section', '.box', '.footnote-ref',
  '.footnote-backref', '.img-missing', '.code-head', '.ct', 'svg', 'del.w', '.gone', 'script', 'style',
].join(', ');
/** The blocks a sentence stays inside: text in two of them is never read as one. */
const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, blockquote, figcaption, summary, caption, div';

export const LANG_NAMES = { 'en-US': 'English (US)', 'en-GB': 'English (UK)' } as const;
export type Lang = keyof typeof LANG_NAMES;
export const lang = (): Lang => (prefs.spellLang in LANG_NAMES ? prefs.spellLang : 'en-US');

/** The dictionary's answers, by language: true for a word it knows. */
const known = new Map<string, Map<string, boolean>>();
const answers = () => {
  let m = known.get(lang());
  if (!m) known.set(lang(), (m = new Map()));
  return m;
};
/** "Ignore it in this file": the tab's words, by lowercased path, until Visor closes. */
const ignored = new Map<string, Set<string>>();
const ignoredHere = () => {
  const path = state.shown?.path.toLowerCase() ?? '';
  let set = ignored.get(path);
  if (!set) ignored.set(path, (set = new Set()));
  return set;
};

/** The marked words, in the page's order. */
let ranges: Range[] = [];
/** The one F7 or a right-click is on. */
let now: Range | null = null;
/** How many words the reader's own dictionary holds (for the menus and Settings). */
let ownWords = 0;
/** When the reader last typed: the word under the caret is not marked while it is being typed. */
let typedAt = 0;

/** Whether words are marked now: spell check on, a file shown, and editing (or Settings says always). */
function spellActive(): boolean {
  return prefs.spell && !!state.shown?.doc && !app.classList.contains('s-start') && (editing() || prefs.spellWhen === 'always');
}
export const misspellings = () => ranges.length;

// ---- Finding the words
interface Piece { node: Text; at: number }
/** The text of each block, with where each of its text nodes starts in it. Skipped text reads as a space, so the
 *  words on either side of a piece of code never join. */
function blocks(): { text: string; pieces: Piece[] }[] {
  const out: { text: string; pieces: Piece[] }[] = [];
  let block: Element | null = null;
  let text = '';
  let pieces: Piece[] = [];
  const flush = () => {
    if (pieces.length) out.push({ text, pieces });
    text = '';
    pieces = [];
  };
  const walk = document.createTreeWalker(docEl, NodeFilter.SHOW_TEXT);
  const skip = new Map<Element, boolean>();
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const parent = n.parentElement;
    if (!parent) continue;
    let off = skip.get(parent);
    if (off === undefined) skip.set(parent, (off = !!parent.closest(SKIP)));
    const b = parent.closest(BLOCK);
    if (b !== block) {
      flush();
      block = b;
    }
    if (off) {
      text += ' ';
      continue;
    }
    pieces.push({ node: n, at: text.length });
    text += n.data;
  }
  flush();
  return out;
}

/** A DOM point for an offset in a block's text. */
function point(pieces: Piece[], offset: number, end: boolean): [Text, number] | null {
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = pieces[i];
    const len = p.node.data.length;
    if (offset > p.at || (offset === p.at && !end)) return offset - p.at <= len ? [p.node, offset - p.at] : null;
  }
  return null;
}

/** The word being typed: the caret sits at its end, and the reader typed a moment ago. */
function typing(r: Range): boolean {
  if (!editing() || Date.now() - typedAt > 1500) return false;
  const sel = getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
  return sel.anchorNode === r.endContainer && sel.anchorOffset === r.endOffset;
}

let generation = 0;
/** Marks the misspelled words on the page (or clears the marks when spell check is not on now). */
export async function check() {
  const gen = ++generation;
  if (!spellActive()) return draw([]);
  const found = blocks().map((b) => ({ b, words: wordsOf(b.text) }));
  const map = answers();
  const ask = [...new Set(found.flatMap((f) => f.words.map((w) => w.text)).filter((w) => !map.has(w)))];
  if (ask.length) {
    const asked = lang();
    try {
      const wrong = new Set(await invoke<string[]>('spell_check', { lang: asked, words: ask }));
      const into = known.get(asked)!;
      for (const w of ask) into.set(w, !wrong.has(w));
    } catch {
      return;
    }
    // The page or the setting moved on meanwhile: the newer check draws.
    if (gen !== generation) return;
    if (asked !== lang()) return void check();
  }
  const skip = ignoredHere();
  const out: Range[] = [];
  let held = false;
  for (const { b, words } of found) {
    for (const w of words) {
      if (map.get(w.text) !== false || skip.has(w.text)) continue;
      const a = point(b.pieces, w.start, false);
      const z = point(b.pieces, w.end, true);
      if (!a || !z) continue;
      const r = new Range();
      r.setStart(a[0], a[1]);
      r.setEnd(z[0], z[1]);
      if (!typing(r)) out.push(r);
      else held = true;
    }
  }
  draw(out);
  // The word being typed is looked at again once the reader stops for a moment, even with the caret still on it.
  if (held) checkSoon(1600);
}

function draw(list: Range[]) {
  ranges = list;
  if (now && !list.some((r) => same(r, now!))) now = null;
  CSS.highlights.set('spell', new Highlight(...list));
  if (now) CSS.highlights.set('spell-now', new Highlight(now));
  else CSS.highlights.delete('spell-now');
  syncButton();
}
const same = (a: Range, b: Range) => a.compareBoundaryPoints(Range.START_TO_START, b) === 0 && a.compareBoundaryPoints(Range.END_TO_END, b) === 0;

let timer = 0;
/** Checks again after a pause (typing, a redraw), or at once. */
function checkSoon(ms = 300) {
  clearTimeout(timer);
  timer = window.setTimeout(() => void check(), ms);
}

// ---- The format bar's button
function syncButton() {
  const b = document.getElementById('tb-spell');
  if (!b) return;
  const n = ranges.length;
  b.classList.toggle('off', !prefs.spell);
  const badge = b.querySelector<HTMLElement>('.n')!;
  badge.textContent = String(n);
  badge.hidden = !prefs.spell || !n;
  b.dataset.tip = !prefs.spell
    ? 'Spelling: off (Ctrl+Alt+S turns it on)'
    : n ? `Spelling: ${n} word${n === 1 ? '' : 's'} to check (F7 goes to the next)` : 'Spelling: nothing marked';
  b.setAttribute('aria-label', prefs.spell ? `Spelling, ${n} marked` : 'Spelling, off');
}

async function refreshOwn() {
  try {
    ownWords = (await invoke<{ path: string; words: number }>('spell_dictionary')).words;
  } catch {
    // The count stays as it was.
  }
  document.dispatchEvent(new Event('visor-spell'));
}
export const ownCount = () => ownWords;
const ownLabel = () => `Your dictionary${ownWords ? ` (${ownWords} word${ownWords === 1 ? '' : 's'})` : ''}…`;

/** Opens the reader's dictionary in Windows' editor for .txt files (Notepad). */
export function editOwn() {
  invoke('spell_open_dictionary').catch((err) => toast(String(err)));
}

/** The Spelling button's menu: on or off, the next word, while reading too, the language, the reader's dictionary. */
export function openSpellMenu(btn: HTMLButtonElement, keyboard = false) {
  if (menuUnder(btn)) return closeMenu(true);
  const on = prefs.spell;
  openMenu({
    id: 'spell-menu', under: btn, align: 'end', label: 'Spelling', activate: keyboard,
    items: [
      { id: 'h', label: 'Spelling', heading: true },
      { id: 'on', label: 'Check spelling', checked: on, shortcut: 'Ctrl+Alt+S' },
      { id: 'next', label: on && ranges.length ? `Next misspelling (${ranges.length} in this file)` : 'Next misspelling', shortcut: 'F7', disabled: !on || !ranges.length },
      { id: 'read', label: 'Also mark them while reading', checked: prefs.spellWhen === 'always' },
      'separator',
      { id: 'h2', label: 'Language', heading: true },
      ...(Object.keys(LANG_NAMES) as Lang[]).map((l) => ({ id: l, label: LANG_NAMES[l], checked: lang() === l })),
      'separator',
      { id: 'dict', label: ownLabel(), icon: 'i-book', tip: 'Opens the words you added in Notepad: one word per line' },
    ],
    onPick: (id) => {
      if (id === 'on') toggleSpell();
      else if (id === 'next') nextMisspelling(1);
      else if (id === 'read') setSpellPref('spellWhen', prefs.spellWhen === 'always' ? 'editing' : 'always');
      else if (id === 'dict') editOwn();
      else if (id in LANG_NAMES) setSpellPref('spellLang', id as Lang);
    },
  });
}

/** Saved, and shown at once (in Settings too, when it is open). */
function setSpellPref<K extends 'spell' | 'spellWhen' | 'spellLang'>(key: K, value: (typeof prefs)[K]) {
  setPref(key, value);
}

/** Ctrl+Alt+S, and the menus' Check spelling. */
export function toggleSpell() {
  setSpellPref('spell', !prefs.spell);
  toast(prefs.spell ? `Spell check on${prefs.spellWhen === 'always' || editing() ? '' : ': words are marked while you edit'}` : 'Spell check off');
}

// ---- F7, Shift+F7
/** Goes to the next (or previous) marked word: selected while editing, so typing replaces it; lit while reading. */
export function nextMisspelling(dir: 1 | -1) {
  if (!ranges.length) {
    toast(prefs.spell ? (spellActive() ? 'No misspellings marked in this file' : 'Words are marked while you edit (Ctrl+E)') : 'Spell check is off (Ctrl+Alt+S)');
    return;
  }
  // From the caret while editing, else from the one F7 went to last, else from the top of the window.
  const sel = getSelection();
  let from: Range | null = null;
  if (editing() && sel?.rangeCount && docEl.contains(sel.anchorNode)) from = sel.getRangeAt(0);
  else if (now) from = now;
  let pick: Range | undefined;
  if (from) {
    const f = from;
    pick = dir > 0
      ? ranges.find((r) => r.compareBoundaryPoints(Range.START_TO_END, f) >= 0 && !same(r, f))
      : [...ranges].reverse().find((r) => r.compareBoundaryPoints(Range.END_TO_START, f) <= 0 && !same(r, f));
  } else {
    const top = scroller.getBoundingClientRect().top;
    pick = dir > 0 ? ranges.find((r) => r.getBoundingClientRect().top >= top) : [...ranges].reverse().find((r) => r.getBoundingClientRect().bottom <= top + scroller.clientHeight);
  }
  pick ??= dir > 0 ? ranges[0] : ranges[ranges.length - 1];
  goTo(pick);
}
function goTo(r: Range) {
  now = r;
  CSS.highlights.set('spell-now', new Highlight(r));
  const box = r.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  if (box.top < view.top + 60 || box.bottom > view.bottom - 40) scroller.scrollTop += box.top - view.top - view.height / 3;
  if (editing()) {
    docEl.focus({ preventScroll: true });
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r.cloneRange());
  }
}

// ---- The right-click menu on a marked word
/** The marked word under a point (a right-click), if any. */
export function spellAt(x: number, y: number): Range | null {
  if (!ranges.length) return null;
  for (const r of ranges) {
    for (const b of Array.from(r.getClientRects())) {
      // The wavy line sits a few pixels under the word: a click on it counts.
      if (x >= b.left - 1 && x <= b.right + 1 && y >= b.top - 1 && y <= b.bottom + 5) return r;
    }
  }
  return null;
}

/** Suggestions first, then Add to your dictionary and Ignore it in this file, then the page's usual menu: while
 *  editing, Cut, Copy, Paste, and "Insert after this block…" (the editing menu); while reading, "More…" (the reading
 *  menu). `more` opens that usual menu. */
export async function wordMenu(e: MouseEvent, r: Range, more: () => void) {
  const word = r.toString();
  const ed = editing();
  now = r;
  CSS.highlights.set('spell-now', new Highlight(r));
  if (ed) caretToPoint(e.clientX, e.clientY);
  const suggestions = ed ? await invoke<string[]>('spell_suggest', { lang: lang(), word }).catch(() => [] as string[]) : [];
  const sel = getSelection();
  const none = !sel || !sel.rangeCount || sel.isCollapsed;
  const cell = !!(r.startContainer.parentElement?.closest('td, th'));
  const items: MenuEntry[] = [
    ...suggestions.map((s, i) => ({ id: `sp:${i}`, label: s })),
    { id: 'sp:none', label: 'No suggestions', disabled: true, hidden: !ed || suggestions.length > 0 },
    'separator',
    { id: 'sp:add', label: `Add "${word}" to your dictionary`, icon: 'i-book', tip: 'Never marked again, in any file' },
    { id: 'sp:ignore', label: 'Ignore it in this file', icon: 'i-eye', tip: 'Until Visor closes' },
    'separator',
    ...(ed
      ? ([
        { id: 'cut', label: 'Cut', icon: 'i-scissors', shortcut: 'Ctrl+X', disabled: none },
        { id: 'copy', label: 'Copy', icon: 'i-copy', shortcut: 'Ctrl+C', disabled: none },
        { id: 'paste', label: 'Paste', icon: 'i-paste', shortcut: 'Ctrl+V', tip: 'Pastes as plain text' },
        'separator',
        { id: 'sp:more', label: cell ? 'Insert or change the table…' : 'Insert after this block…', icon: 'i-table' },
      ] as MenuEntry[])
      : ([{ id: 'sp:more', label: 'More…', icon: 'i-more', tip: 'Copy, Edit here' }] as MenuEntry[])),
  ];
  openMenu({
    id: 'ctx-menu', at: { x: e.clientX, y: e.clientY }, label: `Spelling: ${word}`, items,
    onClose: () => {
      if (now === r) {
        now = null;
        CSS.highlights.delete('spell-now');
      }
    },
    onPick: (id) => {
      if (id.startsWith('sp:') && /^\d+$/.test(id.slice(3))) return replace(r, suggestions[Number(id.slice(3))]);
      if (id === 'sp:add') return void addWord(word);
      if (id === 'sp:ignore') {
        ignoredHere().add(word);
        return void check();
      }
      if (id === 'sp:more') return more();
      void pickEdit(id);
    },
  });
}

/** A suggestion takes the word's place, as if typed: the editor saves it, and Ctrl+Z takes it back. */
function replace(r: Range, text: string | undefined) {
  if (!text || !editing() || !docEl.contains(r.startContainer)) return;
  docEl.focus({ preventScroll: true });
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r.cloneRange());
  document.execCommand('insertText', false, text);
}

async function addWord(word: string) {
  try {
    ownWords = await invoke<number>('spell_add', { word });
  } catch (err) {
    return toast(String(err));
  }
  for (const m of known.values()) m.set(word, true);
  toast(`Added "${word}" to your dictionary`);
  document.dispatchEvent(new Event('visor-spell'));
  void check();
}

// ---- Wiring
export function wireSpell() {
  // Any change to the page's text or elements (typing, a redraw, another file), checked once it settles.
  new MutationObserver(() => checkSoon()).observe(docEl, { childList: true, subtree: true, characterData: true });
  // Editing starting or stopping, or the start screen (the window's other classes, such as scrolling's, change
  // nothing).
  let mode = '';
  new MutationObserver(() => {
    const m = `${editing()} ${app.classList.contains('s-start')}`;
    if (m !== mode) {
      mode = m;
      checkSoon(0);
    }
  }).observe(app, { attributes: true, attributeFilter: ['class'] });
  docEl.addEventListener('input', () => (typedAt = Date.now()));
  // The caret leaving the word being typed: marked now if it is wrong.
  document.addEventListener('selectionchange', () => {
    if (typedAt && Date.now() - typedAt < 1500) checkSoon(150);
  });
  // A setting (on or off, while reading, the language).
  document.addEventListener('visor-prefs', () => checkSoon(0));
  window.addEventListener('focus', () => void refreshOwn());
  void refreshOwn();
  syncButton();
}
