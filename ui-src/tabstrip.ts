// The tab strip's clicks: a tab, its close button or thumbtack, a middle click, a drag along the strip, and the wheel.
import { $ } from './dom.js';
import { activate, closeTab, pickAndOpen, pinTab, scroller } from './reader.js';
import { pinnedCount, renderTabs, saveSession, state, type Tab, tabById, tabs } from './tabs.js';

export function wireTabs() {
  const strip = $('tabs');
  strip.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('#b-tab-open')) return pickAndOpen();
    const x = target.closest<HTMLElement>('[data-close]');
    if (x) return closeTab(tabById(Number(x.dataset.close)));
    const tack = target.closest<HTMLElement>('[data-unpin]');
    if (tack) return pinTab(tabById(Number(tack.dataset.unpin)), false);
    const tab = target.closest<HTMLElement>('.tab');
    const t = tab && tabById(Number(tab.dataset.id));
    if (t && t !== state.active) activate(t);
  });
  // A middle click closes a tab. Its mousedown would start the browser's autoscroll.
  strip.addEventListener('mousedown', (e) => {
    if (e.button === 1) e.preventDefault();
  });
  strip.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const tab = (e.target as HTMLElement).closest<HTMLElement>('.tab');
    if (tab) closeTab(tabById(Number(tab.dataset.id)));
  });
  // Dragging a tab along the strip moves it (the new order is kept in the session). The click that ends a drag does
  // not also switch tabs.
  let drag: { tab: Tab; x: number; pointer: number; moved: boolean } | null = null;
  let dragged = false;
  const endDrag = () => {
    if (drag?.moved) {
      dragged = true;
      setTimeout(() => (dragged = false), 0);
    }
    drag = null;
  };
  strip.addEventListener('pointerdown', (e) => {
    const target = e.target as HTMLElement;
    const el = target.closest<HTMLElement>('.tab');
    const t = el && !target.closest('[data-close], [data-unpin]') && e.button === 0 ? tabById(Number(el.dataset.id)) : undefined;
    drag = t ? { tab: t, x: e.clientX, pointer: e.pointerId, moved: false } : null;
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointer || !tabs.includes(drag.tab)) return;
    // The button went up where no event said so (Alt+Tab mid-drag): the drag is over.
    if (!(e.buttons & 1)) return endDrag();
    if (!drag.moved && Math.abs(e.clientX - drag.x) < 8) return;
    drag.moved = true;
    const others = [...strip.querySelectorAll<HTMLElement>('.tab')].filter((el) => Number(el.dataset.id) !== drag!.tab.id);
    let to = others.findIndex((el) => { const r = el.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
    if (to < 0) to = others.length;
    // A pinned tab moves only among the pinned ones, and another tab only after them.
    const pins = pinnedCount() - (drag.tab.pinned ? 1 : 0);
    to = drag.tab.pinned ? Math.min(to, pins) : Math.max(to, pins);
    const from = tabs.indexOf(drag.tab);
    if (to === from) return;
    tabs.splice(from, 1);
    tabs.splice(to, 0, drag.tab);
    renderTabs();
    saveSession(() => scroller.scrollTop);
  });
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  strip.addEventListener('click', (e) => {
    if (dragged) e.stopImmediatePropagation();
  }, { capture: true });
  // A wheel over the strip scrolls it sideways when the tabs do not fit.
  strip.addEventListener('wheel', (e) => {
    if (strip.scrollWidth > strip.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      strip.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
}
