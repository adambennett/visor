// What changes how the page is seen: the side panel, focus mode, the reading width and text size, stepping through the
// changes, and scrolling from the ruler and the status bar.
import { $, toast } from './dom.js';
import { applyPrefs, prefs, type Prefs, savePrefs, WIDTH_NAMES } from './prefs.js';
import { anchorNow, app, current, onScroll, restore, scroller } from './reader.js';
import { hasMarks, nextChange } from './review.js';

export function toggleRail() {
  prefs.rail = !prefs.rail;
  savePrefs();
  applyPrefs();
  onScroll();
}
export function toggleFocus(on?: boolean) {
  app.classList.toggle('s-focus', on);
  app.classList.remove('reading');
  onScroll();
}
/** Focus mode's pill fades while you read (scroll) and comes back when the pointer moves. */
export function wireFocusFade() {
  scroller.addEventListener('scroll', () => {
    if (app.classList.contains('s-focus')) app.classList.add('reading');
  }, { passive: true });
  window.addEventListener('mousemove', () => app.classList.remove('reading'), { passive: true });
}
/** Changes a preference that moves the text, keeping the reader on the same line. */
function relayout(change: () => void) {
  const keep = anchorNow();
  change();
  savePrefs();
  applyPrefs();
  if (keep.id) restore(keep);
  onScroll();
}
export function cycleWidth() {
  const order: Prefs['width'][] = ['comfortable', 'wide', 'full'];
  relayout(() => (prefs.width = order[(order.indexOf(prefs.width) + 1) % order.length]));
  toast(`Reading width: ${WIDTH_NAMES[prefs.width]}`);
}
export function zoom(step: number) {
  relayout(() => (prefs.zoom = step === 0 ? 100 : Math.min(200, Math.max(60, prefs.zoom + step))));
}

/** F8 and the bar's arrows: the next or previous change. */
export function change(dir: 1 | -1) {
  if (!current()) return;
  if (!prefs.marks) return toast('Review marks are off (Settings)');
  if (nextChange(dir)) return;
  const r = current()?.review;
  if (!r) toast('Nothing changed since you last read it');
  else if (!hasMarks() && r.rewritten) toast('Show marks to step through the changes');
  else toast('No change here can be marked on the page');
}

/** The wheel over the status bar scrolls the page, as far and as smoothly as over the page itself, so the bar (open
 *  while the pointer is on it) shows the place changing. Only the status bar: the window's other bars stay still. */
export function wireStatusWheel() {
  let target: number | null = null;
  let turned = 0;
  scroller.addEventListener('scrollend', () => (target = null));
  document.querySelector<HTMLElement>('.status')!.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * scroller.clientHeight : e.deltaY;
    if (!dy) return;
    const max = scroller.scrollHeight - scroller.clientHeight;
    // A turn that comes while the last one's glide is still under way adds to where it is going, not to where the page
    // is now (a glide lasts well under half a second; an older target, or one the page reached, is not used).
    const now = performance.now();
    const gliding = target !== null && now - turned < 500 && Math.abs(target - scroller.scrollTop) > 1;
    turned = now;
    const to = Math.max(0, Math.min(max, (gliding ? target! : scroller.scrollTop) + dy));
    if (Math.abs(to - scroller.scrollTop) < 1) {
      target = null;
      return;
    }
    target = to;
    scroller.scrollTo({ top: to, behavior: 'smooth' });
  }, { passive: false });
}

/** Dragging on the ruler scrolls to that place in the file. */
export function dragRuler(e: PointerEvent) {
  const ruler = $('ruler');
  const rect = ruler.getBoundingClientRect();
  const move = (ev: PointerEvent) => {
    const frac = Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height));
    scroller.scrollTop = frac * (scroller.scrollHeight - scroller.clientHeight);
  };
  move(e);
  ruler.setPointerCapture(e.pointerId);
  ruler.onpointermove = move;
  ruler.onpointerup = () => {
    ruler.onpointermove = null;
    ruler.onpointerup = null;
  };
}
