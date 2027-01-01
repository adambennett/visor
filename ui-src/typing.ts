// Typing in the page while it is edited (edit.ts holds the session and saves it): what Enter, Backspace, and the
// formatting keys do, which changes the browser may make itself, paste, links, and task boxes. A change stays inside
// one block, so a save can always tell which block it belongs to.
import { $, svg, toast } from './dom.js';
import {
  busyRewriting, contentOf, dropEdits, editing, hasNested, keepMine, kindOf, markDirty, recolorIdle, saveNow,
  toggleEdit, unitOf, units,
} from './edit.js';
import { esc } from './format.js';
import { isNestedBlock, type Kind } from './mdwrite.js';

const docEl = $('doc');
/** The next beforeinput is a join the keydown handler let the editor make. */
let allowJoin = false;

// ---- Keys
export function caretAt(el: HTMLElement, atEnd: boolean) {
  const target = el.tagName === 'LI' ? contentOf(el) : el;
  const r = document.createRange();
  r.selectNodeContents(target);
  if (target === el && el.tagName === 'LI') {
    // Before the first nested block.
    const nested = Array.from(el.childNodes).find((k) => isNestedBlock(k));
    if (nested && atEnd) r.setEndBefore(nested);
  }
  r.collapse(!atEnd);
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
}
/** The text between a block's start (or end) and the caret, to tell whether the caret is at its edge. */
function edgeText(unit: HTMLElement, toStart: boolean): string | null {
  const sel = getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
  const at = sel.getRangeAt(0);
  const r = document.createRange();
  const content = unit.tagName === 'LI' ? contentOf(unit) : unit;
  r.selectNodeContents(content);
  if (toStart) r.setEnd(at.startContainer, at.startOffset);
  else {
    r.setStart(at.startContainer, at.startOffset);
    const nested = Array.from(content.childNodes).find((k) => isNestedBlock(k));
    if (nested) r.setEndBefore(nested);
  }
  const frag = r.cloneContents();
  // The editor's placeholder <br> at the end of a block is not text.
  if (!toStart && frag.lastChild?.nodeName === 'BR') frag.lastChild.remove();
  if (frag.querySelector('img, br, .img-missing')) return 'x';
  return (frag.textContent || '').replace(/[​\n]/g, '');
}
const empty = (u: HTMLElement) => !(u.tagName === 'LI' ? contentOf(u) : u).textContent?.replace(/[​\s]/g, '') && !u.querySelector('img, .img-missing');
const plainItem = (li: Element | null) => !!li && li.tagName === 'LI' && kindOf(li) === 'li' && !li.classList.contains('task') && !hasNested(li);
const taskItem = (li: Element | null) => !!li && li.tagName === 'LI' && kindOf(li) === 'li' && li.classList.contains('task') && !hasNested(li);
const exec = (cmd: string, value?: string) => document.execCommand(cmd, false, value);

// ---- Bold, italic, or strikethrough pressed with nothing selected. The browser keeps the style as
// pending for the next letter, changing nothing on the page, and it keeps one too when a backspace takes out the
// last letter of a style. The toolbar reads that pending style from the browser (editops lit()), so it never keeps
// a record of its own that could disagree with what the next letter will be.
function styleInline(cmd: 'bold' | 'italic' | 'strike') {
  exec(cmd === 'strike' ? 'strikeThrough' : cmd);
  // Nothing on the page changed, so no input or selection event will tell the toolbar.
  document.dispatchEvent(new Event('visor-armed'));
}

function onKeyDown(e: KeyboardEvent) {
  if (!editing()) return;
  const k = e.key.toLowerCase();
  const sel = getSelection();
  const unit = sel?.rangeCount ? unitOf(sel.anchorNode) : null;
  const kind = unit ? kindOf(unit) : null;
  const stop = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  if (e.ctrlKey && !e.altKey) {
    if (k === 'x' && e.shiftKey) {
      stop();
      format('strike');
      return;
    }
    if (k === 's') {
      stop();
      void saveNow();
      return;
    }
    if (k === 'a' && !e.shiftKey) {
      stop();
      if (unit) {
        const r = document.createRange();
        r.selectNodeContents(unit.tagName === 'LI' ? contentOf(unit) : unit);
        sel!.removeAllRanges();
        sel!.addRange(r);
      }
      return;
    }
    if ((k === 'b' || k === 'i') && !e.shiftKey) {
      stop();
      if (unit && kind !== 'code' && sameUnit()) styleInline(k === 'b' ? 'bold' : 'italic');
      return;
    }
    if (e.key === '`' || e.code === 'Backquote') {
      stop();
      if (unit && kind !== 'code' && sameUnit()) inlineCode();
      return;
    }
    if (k === 'k' && !e.shiftKey) {
      stop();
      if (unit && kind !== 'code' && sameUnit()) openLinkPrompt();
      return;
    }
    if (k === 'u' || k === 'j' || k === 'l' || k === 'r') return void e.preventDefault();
  }
  if (e.key === 'Tab') {
    stop();
    if (kind === 'code' && sameUnit()) exec('insertText', '    ');
    return;
  }
  if (e.key === 'Enter') return onEnter(e, unit, kind);
  if (e.key === 'Backspace' || e.key === 'Delete') return onDelete(e, unit, kind, e.key === 'Backspace');
}

/** Whether the selection is inside one block. */
export function sameUnit(): boolean {
  const sel = getSelection();
  if (!sel || !sel.rangeCount) return false;
  const a = unitOf(sel.anchorNode);
  return !!a && a === unitOf(sel.focusNode);
}

function onEnter(e: KeyboardEvent, unit: HTMLElement | null, kind: Kind | null) {
  e.preventDefault();
  e.stopPropagation();
  if (!unit || !kind || !sameUnit()) return;
  if (kind === 'code') return void exec('insertLineBreak');
  if (e.shiftKey) {
    if (kind !== 'h') exec('insertLineBreak');
    return;
  }
  if (kind === 'cell') return;
  if (kind === 'li') {
    if (hasNested(unit)) return;
    if (empty(unit)) return endList(unit);
    if (unit.classList.contains('task')) return splitTask(unit);
    return void exec('insertParagraph');
  }
  exec('insertParagraph');
}

/** Enter on an empty last item: the list ends, and a paragraph starts after it. */
function endList(li: HTMLElement) {
  const list = li.parentElement;
  if (!list || li.nextElementSibling || list.parentElement?.closest('li') || !editing()) return;
  const p = document.createElement('p');
  p.append(document.createElement('br'));
  li.remove();
  list.after(p);
  caretAt(p, false);
  markDirty();
}

/** Enter in a task item: a new unticked task after it, with the text after the caret. */
function splitTask(li: HTMLElement) {
  const tx = contentOf(li);
  const sel = getSelection()!;
  const r = document.createRange();
  r.setStart(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
  r.setEnd(tx, tx.childNodes.length);
  const rest = r.extractContents();
  const item = document.createElement('li');
  item.className = 'task-list-item task';
  const box = document.createElement('span');
  box.className = 'box';
  box.setAttribute('contenteditable', 'false');
  const text = document.createElement('div');
  text.className = 'tx';
  text.append(rest);
  if (!text.textContent) text.append(document.createElement('br'));
  if (!tx.textContent && !tx.querySelector('br, img')) tx.append(document.createElement('br'));
  item.append(box, text);
  li.after(item);
  caretAt(item, false);
  markDirty();
}

function onDelete(e: KeyboardEvent, unit: HTMLElement | null, kind: Kind | null, back: boolean) {
  if (!unit || !kind) return void e.preventDefault();
  const sel = getSelection()!;
  if (!sel.isCollapsed) {
    if (!sameUnit()) e.preventDefault();
    return;
  }
  const edge = edgeText(unit, back);
  if (edge !== '') return;
  const stop = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  const other = (back ? unit.previousElementSibling : unit.nextElementSibling) as HTMLElement | null;
  // An empty paragraph, heading, or item goes, and the caret moves to the block beside it.
  if ((kind === 'p' || kind === 'h' || (kind === 'li' && !hasNested(unit))) && empty(unit)) {
    stop();
    const all = units();
    const i = all.findIndex((u) => u.el === unit);
    const near = back ? all[i - 1] ?? all[i + 1] : all[i + 1] ?? all[i - 1];
    if (!near) return;
    unit.remove();
    caretAt(near.el, back && near === all[i - 1]);
    markDirty();
    return;
  }
  // Two paragraphs, or two plain items, side by side: the editor joins them.
  if ((kind === 'p' && other?.tagName === 'P' && unitOf(other) === other) || (plainItem(unit) && plainItem(other))) {
    allowJoin = true;
    setTimeout(() => (allowJoin = false), 0);
    return;
  }
  if (taskItem(unit) && taskItem(other)) {
    stop();
    const [keep, gone] = back ? [other!, unit] : [unit, other!];
    const into = contentOf(keep);
    const from = contentOf(gone);
    const mark = document.createRange();
    mark.selectNodeContents(into);
    mark.collapse(false);
    into.querySelectorAll(':scope > br:last-child').forEach((b) => b.remove());
    const len = into.childNodes.length;
    while (from.firstChild) into.append(from.firstChild);
    gone.remove();
    const r = document.createRange();
    r.setStart(into, Math.min(len, into.childNodes.length));
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    markDirty();
    return;
  }
  stop();
}

/** Bold, italic, strikethrough, code, or a link on the selection (the toolbar, and the keys). Not in a code block, and
 * not across two blocks. */
export function format(cmd: 'bold' | 'italic' | 'strike' | 'code' | 'link') {
  if (!editing()) return;
  const sel = getSelection();
  const unit = sel?.rangeCount ? unitOf(sel.anchorNode) : null;
  if (!unit || kindOf(unit) === 'code' || !sameUnit()) return;
  if (cmd === 'code') return inlineCode();
  if (cmd === 'link') return openLinkPrompt();
  styleInline(cmd);
}

function inlineCode() {
  const sel = getSelection()!;
  const code = (sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement)?.closest('code');
  if (code && docEl.contains(code)) {
    // In a code span already: it goes back to plain text.
    const r = document.createRange();
    r.selectNode(code);
    sel.removeAllRanges();
    sel.addRange(r);
    exec('insertText', code.textContent || '');
    return;
  }
  if (sel.isCollapsed) return toast('Select the text to mark as code');
  const text = sel.toString().replace(/\n/g, ' ');
  exec('insertHTML', `<code>${esc(text)}</code>`);
}

// ---- Ctrl+K: a small box for the link's address
let linkRange: Range | null = null;
function openLinkPrompt() {
  const sel = getSelection()!;
  linkRange = sel.getRangeAt(0).cloneRange();
  const box = $('link-prompt');
  const input = $<HTMLInputElement>('lp-in');
  const a = (sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement)?.closest('a[href]');
  input.value = a?.getAttribute('href') ?? '';
  const rect = linkRange.getBoundingClientRect();
  const top = rect.bottom + 8;
  box.style.top = `${Math.min(top, window.innerHeight - 60)}px`;
  box.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 440))}px`;
  box.hidden = false;
  input.focus();
  input.select();
}
export function closeLinkPrompt(apply = false) {
  const box = $('link-prompt');
  if (box.hidden) return;
  box.hidden = true;
  const url = $<HTMLInputElement>('lp-in').value.trim();
  const r = linkRange;
  linkRange = null;
  if (!r || !editing()) return;
  docEl.focus({ preventScroll: true });
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  if (!apply) return;
  if (!url) {
    exec('unlink');
    return;
  }
  if (r.collapsed) exec('insertHTML', `<a href="${esc(url)}">${esc(url)}</a>`);
  else exec('createLink', url);
}

// ---- Typing guards, paste, boxes, links
function onBeforeInput(e: InputEvent) {
  if (!editing()) return;
  const t = e.inputType;
  if (t === 'historyUndo' || t === 'historyRedo') return;
  if (t.startsWith('format') || t === 'insertFromDrop' || t === 'deleteByDrag' || t === 'insertFromPaste' || t === 'insertLink') {
    e.preventDefault();
    return;
  }
  if (allowJoin && t.startsWith('delete')) {
    allowJoin = false;
    return;
  }
  const ranges = e.getTargetRanges();
  const ok = ranges.length
    ? ranges.every((r) => {
        const u = unitOf(r.startContainer);
        return !!u && u === unitOf(r.endContainer);
      })
    : sameUnit();
  if (!ok) e.preventDefault();
}

function onPaste(e: ClipboardEvent) {
  if (!editing()) return;
  e.preventDefault();
  pastePlain(e.clipboardData?.getData('text/plain') ?? '');
}

/** Plain text pasted at the caret: lines in a code block, paragraphs in a paragraph, one line anywhere else. */
export function pastePlain(raw: string) {
  const sel = getSelection();
  const unit = sel?.rangeCount ? unitOf(sel.anchorNode) : null;
  if (!editing() || !unit || !sameUnit()) return;
  const kind = kindOf(unit);
  const text = raw.replace(/\r\n?/g, '\n');
  if (!text) return;
  if (kind === 'code') return void exec('insertText', text);
  if (kind !== 'p') return void exec('insertText', text.replace(/\s*\n\s*/g, ' ').trim());
  const paras = text.split(/\n[ \t]*\n+/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  paras.forEach((p, i) => {
    if (i) exec('insertParagraph');
    exec('insertText', p);
  });
}

function onClick(e: MouseEvent) {
  if (!editing()) return;
  const target = e.target as HTMLElement;
  const box = target.closest('.box');
  const li = box?.closest<HTMLElement>('li.task');
  if (box && li && docEl.contains(li)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const on = !li.classList.contains('done');
    li.classList.toggle('done', on);
    box.classList.toggle('on', on);
    box.innerHTML = on ? svg('i-check') : '';
    markDirty();
    return;
  }
  // A link is text to edit here: Ctrl+click follows it.
  const a = target.closest('a[href]');
  if (a && !a.classList.contains('anchor') && !e.ctrlKey) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  // A triple click selects the block, not into the next one.
  if (e.detail === 3) {
    const u = unitOf(target);
    if (u) {
      const r = document.createRange();
      r.selectNodeContents(u.tagName === 'LI' ? contentOf(u) : u);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }
}

export function wireTyping() {
  docEl.addEventListener('keydown', onKeyDown);
  docEl.addEventListener('beforeinput', (e) => {
    if (busyRewriting()) e.preventDefault();
  }, { capture: true });
  docEl.addEventListener('beforeinput', onBeforeInput);
  docEl.addEventListener('input', () => markDirty());
  docEl.addEventListener('paste', onPaste);
  docEl.addEventListener('click', onClick, { capture: true });
  docEl.addEventListener('mousedown', (e) => {
    // The third click of a triple click would select past the block: the click handler selects the block instead.
    if (editing() && e.detail >= 3) e.preventDefault();
  });
  docEl.addEventListener('dragstart', (e) => editing() && e.preventDefault());
  docEl.addEventListener('drop', (e) => editing() && e.preventDefault());
  document.addEventListener('selectionchange', () => editing() && recolorIdle());
  $('b-edit').addEventListener('click', () => void toggleEdit());
  $('eb-mine').addEventListener('click', () => void keepMine());
  $('eb-theirs').addEventListener('click', () => void dropEdits());
  $('eb-retry').addEventListener('click', () => void saveNow());
  $('eb-drop').addEventListener('click', () => void dropEdits());
  const input = $<HTMLInputElement>('lp-in');
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      closeLinkPrompt(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeLinkPrompt(false);
    }
  });
  input.addEventListener('blur', () => setTimeout(() => closeLinkPrompt(false), 0));
}
