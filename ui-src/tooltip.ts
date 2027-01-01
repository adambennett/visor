// Visor's tooltips, one look and timing for every tip: a dark navy rounded card that fades in a short moment after the
// pointer comes to rest on an element, or when the keyboard's Tab lands on it. The browser's own title tip never shows.
//
// An element's tip is its data-tip. A title anywhere in the page, now or later (the rendered document's links, a
// button a script draws), is moved into data-tip the moment it appears, so the native tip has nothing to show; an SVG
// <title> is moved onto its <svg> the same way. A control with no words (an icon button) keeps its tip as its
// accessible name (aria-label); anything else gets it as its description.
//
// Where: centered below the element, 8px off (above it when there is no room below), inside the window with an 8px
// margin; never over the element. A menu's items (data-tip-side="right" on the menu) open theirs beside the menu.
// It goes on pointer leave, mouse down, a scroll or wheel, any key, the window losing focus, and a menu opening.
// A tip waits 400 ms; the next one shows at once while a tip is up or has just gone, so moving along a row of buttons
// reads each without the wait again (Windows' own tips do this).

const DELAY = 400;
/** After a tip goes, how long the next one shows without the wait. */
const WARM = 450;
const GAP = 8;
const PAD = 8;
const SVG_NS = 'http://www.w3.org/2000/svg';

let box: HTMLDivElement | null = null;
let timer = 0;
/** The element whose tip shows or waits. */
let current: Element | null = null;
/** The element shown in the box (current once the wait is over). */
let shown: Element | null = null;
/** When the last tip went (0 after a mouse down or a scroll: the next one waits again). */
let goneAt = 0;
/** The tipped element the pointer last moved onto, and the pointer's place after its last move. */
let under: Element | null = null;
let px = -1;
let py = -1;
/** True while a focus that is the page's own doing moves (focusQuietly). */
let quiet = false;
/** Whether the keyboard's focus, rather than the pointer, asked for the tip that shows or waits. */
let byFocus = false;

const tipped = (n: EventTarget | null): Element | null => ((n as Element | null)?.closest?.('[data-tip]') as Element | null) ?? null;

/** The tip box, made once. */
function tipBox(): HTMLDivElement {
  if (!box) {
    box = document.createElement('div');
    box.className = 'vtip';
    box.id = 'vtip';
    box.setAttribute('role', 'tooltip');
    box.setAttribute('aria-hidden', 'true');
    document.body.appendChild(box);
  }
  return box;
}

/** A long path or address breaks after its separators rather than anywhere (the zero-width spaces only mark where it
 *  may); short words are left alone. */
const ZWSP = String.fromCharCode(0x200b);
const breakable = (s: string) => s.replace(/\S{28,}/g, (w) => w.replace(/([\\/])(?=\S)/g, `$1${ZWSP}`));

function show(target: Element) {
  const text = target.getAttribute('data-tip') || '';
  const r = target.getBoundingClientRect();
  if (!text || !target.isConnected || (r.width === 0 && r.height === 0)) {
    hide(false);
    return;
  }
  const b = tipBox();
  b.textContent = breakable(text);
  b.style.left = '0px';
  b.style.top = '0px';
  const w = b.offsetWidth;
  const h = b.offsetHeight;
  const W = window.innerWidth;
  const H = window.innerHeight;
  let left: number | null = null;
  let top = 0;
  const side = target.closest('[data-tip-side="right"]');
  if (side && side !== target) {
    // Beside the menu (or what carries data-tip-side): to its right, else to its left, level with the item.
    const s = side.getBoundingClientRect();
    if (s.right + GAP + w <= W - PAD) left = s.right + GAP;
    else if (s.left - GAP - w >= PAD) left = s.left - GAP - w;
    top = Math.max(PAD, Math.min(r.top + r.height / 2 - h / 2, H - h - PAD));
  }
  if (left === null) {
    left = Math.max(PAD, Math.min(r.left + r.width / 2 - w / 2, W - w - PAD));
    const below = H - PAD - (r.bottom + GAP);
    const above = r.top - GAP - PAD;
    if (h <= below) top = r.bottom + GAP;
    else if (h <= above) top = r.top - GAP - h;
    // Too tall for either side: the roomier one, held inside the window.
    else top = below >= above ? Math.max(PAD, Math.min(r.bottom + GAP, H - h - PAD)) : Math.max(PAD, r.top - GAP - h);
  }
  b.style.left = `${Math.round(left)}px`;
  b.style.top = `${Math.round(top)}px`;
  b.classList.add('on');
  shown = target;
}

/** Takes the tip away. cool: the next tip waits its full delay (after a click, a scroll, or a menu). */
function hide(cool: boolean) {
  window.clearTimeout(timer);
  const was = !!box?.classList.contains('on');
  current = null;
  shown = null;
  box?.classList.remove('on');
  goneAt = cool ? 0 : was ? performance.now() : goneAt;
}

/** Takes any tip away; the next one waits again. For a menu that opens, a dialog, a drag. */
export function hideTip() {
  hide(true);
}

/** The tip shows after the delay (at once while one is up or has just gone), if its element is still the one asked about. */
function begin(target: Element, focus = false) {
  if (target === current) return;
  const warm = !!box?.classList.contains('on') || (goneAt > 0 && performance.now() - goneAt < WARM);
  hide(false);
  current = target;
  byFocus = focus;
  if (warm) show(target);
  else timer = window.setTimeout(() => { if (current === target) show(target); }, DELAY);
}

/** Puts the focus on el as the page's own doing (a menu handing it back): no tip shows for it. */
export function focusQuietly(el: HTMLElement, options?: FocusOptions) {
  quiet = true;
  try {
    el.focus(options);
  } finally {
    quiet = false;
  }
}

// ---- Moving title into data-tip, and the accessible name or description.

/** What a keyboard or a screen reader lands on: its tip can be its name. */
const INTERACTIVE = 'button, a[href], input, select, textarea, [tabindex], [role="button"], [role="menuitem"], [role="option"], [role="tab"]';

/** The tip as a control's accessible name (when it has no words of its own) or as an element's description, unless
 *  the page set those itself. A name only on a control: a status item whose words come later keeps them as its name. */
function label(el: Element) {
  // In the document only a title the file wrote is described; Visor's decoration there names itself (enhance.ts).
  if (!el.hasAttribute('data-md-title') && el.closest('#doc')) return;
  const tip = el.getAttribute('data-tip') || '';
  const mine = el.getAttribute('data-tip-aria');
  if (mine === 'label') el.removeAttribute('aria-label');
  if (mine === 'desc') el.removeAttribute('aria-description');
  el.removeAttribute('data-tip-aria');
  if (!tip) return;
  const words = (el.textContent || '').trim();
  const name = el.getAttribute('aria-label');
  if (!words && name === null && !el.hasAttribute('aria-labelledby') && el.matches(INTERACTIVE)) {
    el.setAttribute('aria-label', tip);
    el.setAttribute('data-tip-aria', 'label');
  } else if (tip !== (name ?? words) && !el.hasAttribute('aria-description')) {
    el.setAttribute('aria-description', tip);
    el.setAttribute('data-tip-aria', 'desc');
  }
}

/** A title becomes the element's data-tip. In the document a link's title is also kept as data-md-title, which the
 * editor's writer reads (ui-src/mdwrite.ts), so a link's "title" survives an edit. */
function adopt(el: Element) {
  const t = el.getAttribute('title');
  if (t === null) return;
  el.removeAttribute('title');
  if (el.closest('#doc')) el.setAttribute('data-md-title', t);
  if (t.trim()) el.setAttribute('data-tip', t);
  label(el);
}

/** An SVG <title> shows the native tip over its drawing: its words go to the <svg> (or its parent) as data-tip. */
function adoptSvgTitle(t: Element) {
  const host = t.parentElement;
  const words = (t.textContent || '').trim();
  t.remove();
  if (host && words && !host.hasAttribute('data-tip')) {
    host.setAttribute('data-tip', words);
    label(host);
  }
}

const isSvgTitle = (n: Element) => n.localName === 'title' && n.namespaceURI === SVG_NS;

/** Everything in (and including) a node that would show a native tip. The page calls it on the document right after
 *  drawing it, so the editor's snapshot of the page (edit.ts) already has the titles moved. */
export function adoptTitles(root: Element) {
  if (root.hasAttribute('title')) adopt(root);
  root.querySelectorAll('[title]').forEach(adopt);
  if (isSvgTitle(root)) adoptSvgTitle(root);
  root.querySelectorAll('title').forEach((t) => { if (isSvgTitle(t)) adoptSvgTitle(t); });
  if (root.hasAttribute('data-tip')) label(root);
  root.querySelectorAll('[data-tip]').forEach(label);
}

function watch() {
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') {
        const el = r.target as Element;
        if (r.attributeName === 'title') adopt(el);
        else {
          label(el);
          // A tip that changes while it shows (Edit becomes Done) says the new words where it is.
          if (el === shown && box?.classList.contains('on')) show(el);
        }
      } else {
        r.addedNodes.forEach((n) => { if (n.nodeType === 1) adoptTitles(n as Element); });
        if (shown && !shown.isConnected) hide(true);
      }
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title', 'data-tip'] });
}

// ---- The events.

/** The pointer moved onto a tipped element: its tip, once per visit. A move reported for a pointer that stayed put
 *  (after a redraw or a scroll) is no move. */
function moved(e: MouseEvent) {
  if (e.clientX === px && e.clientY === py) return;
  px = e.clientX;
  py = e.clientY;
  const t = tipped(e.target);
  // A button held down (a tab or a selection dragged) shows no tips on the way; the element let go over shows its
  // tip only once the pointer moves on to another.
  if (e.buttons) {
    under = t;
    if (current) hide(true);
    return;
  }
  if (t === under) return;
  under = t;
  if (t) begin(t);
  else if (current) hide(false);
}

function left(e: MouseEvent) {
  const t = tipped(e.target);
  const next = e.relatedTarget as Node | null;
  if (t && next && t.contains(next)) return;
  // Into another tipped element: moved() takes it from here (at once, as a tip was up).
  if (!next) under = null;
  if (t && t === current) hide(false);
}

function focused(e: FocusEvent) {
  if (quiet) return;
  const el = e.target as HTMLElement;
  // A text box (a rename box in a tab, Find) always looks keyboard-focused: no tip from what it sits in.
  if (!el.matches || el.matches('input, textarea, select') || el.isContentEditable) return;
  const t = tipped(el);
  // Only a focus the keyboard moved (Tab), not one a click or the page put there.
  if (t && el.matches(':focus-visible')) begin(t, true);
}

/** A scroll takes the tip away, except the one the keyboard asked for: Tab onto something out of view scrolls it in,
 *  and its tip follows it there. */
function scrolled() {
  const t = current;
  if (byFocus && t && t.contains(document.activeElement)) {
    if (shown === t) requestAnimationFrame(() => { if (shown === t) show(t); });
    return;
  }
  hide(true);
}

/** Puts the tip layer on the page: once, before the page draws its parts. */
export function wireTooltips() {
  adoptTitles(document.documentElement);
  watch();
  document.addEventListener('mousemove', moved, { passive: true });
  document.addEventListener('mouseout', left);
  document.addEventListener('focusin', focused);
  document.addEventListener('focusout', (e) => { if (tipped(e.target) === current) hide(false); });
  document.addEventListener('mousedown', () => hide(true), true);
  document.addEventListener('contextmenu', () => hide(true), true);
  document.addEventListener('keydown', () => hide(false), true);
  document.addEventListener('input', () => hide(true), true);
  document.addEventListener('scroll', scrolled, true);
  document.addEventListener('wheel', () => hide(true), { capture: true, passive: true });
  document.addEventListener('dragstart', () => hide(true), true);
  window.addEventListener('blur', () => { under = null; hide(true); });
  window.addEventListener('resize', () => hide(true));
}
