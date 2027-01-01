// The shared menu, a rounded card on the navy surface: the `...` menu, Settings' dropdowns (in place of the native
// select lists, which Windows draws gray and square), and any right-click menu. One menu is open at a time. It opens
// under an element or at a point, moves in to fit the window, and closes on a pick, Esc, Tab, a click outside, a
// scroll behind it, or the window losing focus.
//
// Keys while it is open: Up and Down (wrapping), Home and End walk the enabled items; Enter or Space picks; Esc and
// Tab close it and hand the focus back; typing a name's first letters goes to it (type-ahead). Ctrl, Alt, and F keys
// close it, hand the focus back, and go on to the window (to the document's handlers: an element's own keydown
// handler, such as the editor's on the page, does not see that one key). A click outside closes it and does nothing
// else, as Windows' own menus do.
import { svg } from './dom.js';
import { esc } from './format.js';
import { focusQuietly, hideTip } from './tooltip.js';

export interface MenuItem {
  /** What onPick is given. */
  id: string;
  label: string;
  /** A symbol of the page's sprite (index.html), such as 'i-copy'. */
  icon?: string;
  /** Keys shown at the right, such as 'Ctrl+O'. */
  shortcut?: string;
  /** A check mark at the right: a dropdown's chosen value, or an option that is on. */
  checked?: boolean;
  /** Shown dimmed; the keys and the mouse pass over it. */
  disabled?: boolean;
  /** Left out, so a list can be written once with its conditions. */
  hidden?: boolean;
  /** The tooltip (Visor's own, tooltip.ts), shown beside the menu. */
  tip?: string;
  /** A small label over a group (not an item: the keys and the mouse pass over it). */
  heading?: boolean;
}
/** An item, or a thin line between groups (a line at either end, or two in a row, is not drawn). */
export type MenuEntry = MenuItem | 'separator';

export interface MenuOptions {
  items: MenuEntry[];
  /** Opens with its top-left corner at this point (a right-click's clientX and clientY); it flips left or up to fit. */
  at?: { x: number; y: number };
  /** Or opens under this element (above it when there is no room below). The element wears aria-expanded. */
  under?: HTMLElement;
  /** Under an element: the menu's left edge on the element's (start, the default), or right edge on right (end). */
  align?: 'start' | 'end';
  /** At least as wide as the element it opens under. */
  matchWidth?: boolean;
  /** Its name for a screen reader. */
  label?: string;
  /** An id for the menu's element. */
  id?: string;
  /** listbox: a dropdown's options (role option, aria-selected); menu (the default): commands. */
  role?: 'menu' | 'listbox';
  /** Light an item from the start (opened by the keyboard): the checked one, else the first. */
  activate?: boolean;
  /** Type-ahead letters to apply as it opens (a letter typed on a closed dropdown). */
  typed?: string;
  /** Runs when an item is picked, after the menu has closed and handed the focus back. */
  onPick: (id: string) => void;
  /** Runs when the menu closes, however it closes (before onPick). */
  onClose?: () => void;
}

export interface Menu {
  el: HTMLElement;
  /** Closes it; refocus hands the focus back to where it was (the element it opened under, or what had it). */
  close(refocus?: boolean): void;
}

let open: (Menu & { anchor: HTMLElement | null }) | null = null;

/** Whether the open menu is the one under this element (its trigger's click then closes it). */
export const menuUnder = (el: HTMLElement) => open !== null && open.anchor === el;
export function closeMenu(refocus = false) {
  open?.close(refocus);
}

/** Drops separators at the ends and doubled ones, and hidden items. */
function tidy(entries: MenuEntry[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const e of entries) {
    if (e === 'separator') {
      if (out.length && out[out.length - 1] !== 'separator') out.push(e);
    } else if (!e.hidden) out.push(e);
  }
  while (out[out.length - 1] === 'separator') out.pop();
  return out;
}

export function openMenu(o: MenuOptions): Menu {
  closeMenu();
  hideTip();
  const listbox = o.role === 'listbox';
  const entries = tidy(o.items);
  const icons = entries.some((e) => e !== 'separator' && e.icon);
  // A column for the check mark only when some item can wear one, so a plain menu's keys sit at its right edge.
  const checks = entries.some((e) => e !== 'separator' && e.checked !== undefined);
  const el = document.createElement('div');
  el.className = 'vmenu';
  if (o.id) el.id = o.id;
  el.setAttribute('role', listbox ? 'listbox' : 'menu');
  if (o.label) el.setAttribute('aria-label', o.label);
  el.tabIndex = -1;
  // The items' tips open beside the menu, not over the items below.
  el.dataset.tipSide = 'right';
  el.innerHTML = entries
    .map((e) => {
      if (e === 'separator') return '<div class="vm-sep" role="separator"></div>';
      if (e.heading) return `<div class="vm-head" role="presentation">${esc(e.label)}</div>`;
      const role = listbox
        ? `role="option" aria-selected="${!!e.checked}"`
        : e.checked !== undefined ? `role="menuitemcheckbox" aria-checked="${e.checked}"` : 'role="menuitem"';
      const icon = icons ? `<span class="vm-ic">${e.icon ? svg(e.icon) : ''}</span>` : '';
      const keys = e.shortcut ? `<kbd>${esc(e.shortcut)}</kbd>` : '';
      return `<button type="button" class="vm-item${e.checked ? ' on' : ''}" ${role} tabindex="-1" data-id="${esc(e.id)}"${e.disabled ? ' disabled aria-disabled="true"' : ''}${e.tip ? ` data-tip="${esc(e.tip)}"` : ''}>${icon}<span class="vm-l">${esc(e.label)}</span>${keys}${checks ? svg('i-check', 'i vm-check') : ''}</button>`;
    })
    .join('');
  el.style.visibility = 'hidden';
  document.body.appendChild(el);

  // Where it goes: under the element (or above it), or at the point, inside the window with an 8px margin.
  const pad = 8;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const anchor = o.under ?? null;
  if (anchor && o.matchWidth) el.style.minWidth = `${Math.ceil(anchor.getBoundingClientRect().width)}px`;
  let w = el.offsetWidth;
  let h = el.offsetHeight;
  let left: number;
  let top: number;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    left = o.align === 'end' ? r.right - w : r.left;
    const below = H - r.bottom - 6 - pad;
    const above = r.top - 6 - pad;
    if (h <= below || below >= above) {
      top = r.bottom + 6;
      if (h > below) el.style.maxHeight = `${Math.max(120, below)}px`;
    } else {
      if (h > above) el.style.maxHeight = `${Math.max(120, above)}px`;
      h = el.offsetHeight;
      top = r.top - 6 - h;
    }
  } else {
    const p = o.at ?? { x: W / 2, y: H / 3 };
    if (h > H - 2 * pad) el.style.maxHeight = `${H - 2 * pad}px`;
    h = el.offsetHeight;
    left = p.x + w > W - pad ? p.x - w : p.x;
    top = p.y + h > H - pad ? p.y - h : p.y;
  }
  w = el.offsetWidth;
  el.style.left = `${Math.round(Math.max(pad, Math.min(left, W - w - pad)))}px`;
  el.style.top = `${Math.round(Math.max(pad, Math.min(top, H - el.offsetHeight - pad)))}px`;
  el.style.visibility = '';

  // What had the focus (and a selection in it, such as an edit's caret), to hand back on Esc or a pick.
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const sel = document.getSelection();
  const range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  anchor?.setAttribute('aria-expanded', 'true');

  const items = () => [...el.querySelectorAll<HTMLButtonElement>('.vm-item:not([disabled])')];
  let act: HTMLButtonElement | null = null;
  const light = (b: HTMLButtonElement | null, scroll = true) => {
    act?.classList.remove('act');
    act = b;
    if (!b) {
      el.focus({ preventScroll: true });
      return;
    }
    b.classList.add('act');
    b.focus({ preventScroll: true });
    if (scroll) b.scrollIntoView({ block: 'nearest' });
  };
  const step = (dir: 1 | -1) => {
    const list = items();
    if (!list.length) return;
    const at = act ? list.indexOf(act) : -1;
    light(list[at < 0 ? (dir > 0 ? 0 : list.length - 1) : (at + dir + list.length) % list.length]);
  };

  // Type-ahead: the letters typed within a moment of each other; the same letter again steps through the names that
  // start with it.
  let typed = '';
  let typedAt = 0;
  const typeAhead = (ch: string) => {
    const now = Date.now();
    typed = now - typedAt > 800 ? ch : typed + ch;
    typedAt = now;
    const list = items();
    const word = typed.toLowerCase();
    const same = [...word].every((c) => c === word[0]);
    const named = (b: HTMLButtonElement, w: string) => (b.querySelector('.vm-l')?.textContent || '').toLowerCase().startsWith(w);
    const at = act ? list.indexOf(act) : -1;
    const order = [...list.slice(at + 1), ...list.slice(0, at + 1)];
    const hit = (word.length > 1 ? list.find((b) => named(b, word)) : undefined) ?? (same ? order.find((b) => named(b, word[0])) : undefined);
    if (hit) light(hit);
  };

  let closed = false;
  const close = (refocus = false) => {
    if (closed) return;
    closed = true;
    open = null;
    el.remove();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('resize', onResize);
    anchor?.setAttribute('aria-expanded', 'false');
    if (refocus) {
      const back = anchor ?? before;
      if (back?.isConnected) {
        // Handed back by the menu, not moved by Tab: no tip for it.
        focusQuietly(back, { preventScroll: true });
        // An editable page gets its caret back where it was.
        if (!anchor && range && back.contains(range.startContainer)) {
          const s = document.getSelection();
          s?.removeAllRanges();
          s?.addRange(range);
        }
      }
    }
    o.onClose?.();
  };
  const pick = (b: HTMLButtonElement) => {
    if (b.disabled) return;
    close(true);
    o.onPick(b.dataset.id!);
  };
  const onKey = (e: KeyboardEvent) => {
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (['Shift', 'Control', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return;
    if (e.key === 'Escape' || e.key === 'Tab') {
      stop();
      close(true);
    } else if ((e.ctrlKey && !e.getModifierState('AltGraph')) || e.altKey || e.metaKey || /^F\d+$/.test(e.key)) {
      // A window key (Ctrl+W, Alt+Left, F5): the menu goes, the focus goes back, and the key does what it does.
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      stop();
      step(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Home' || e.key === 'End' || e.key === 'PageUp' || e.key === 'PageDown') {
      stop();
      const list = items();
      light(/Home|PageUp/.test(e.key) ? list[0] ?? null : list[list.length - 1] ?? null);
    } else if (e.key === 'Enter' || (e.key === ' ' && !(typed && Date.now() - typedAt < 800))) {
      stop();
      if (act) pick(act);
    } else if (e.key.length === 1) {
      stop();
      typeAhead(e.key);
    } else stop();
  };
  const onDown = (e: MouseEvent) => {
    const t = e.target as Node;
    if (el.contains(t) || (anchor && anchor.contains(t))) return;
    close(true);
    // The click that ends this press only closes the menu (a click on Settings' backdrop would close Settings too).
    const swallow = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
      done();
    };
    const done = () => {
      window.removeEventListener('click', swallow, true);
      clearTimeout(timer);
    };
    const timer = window.setTimeout(done, 1000);
    window.addEventListener('click', swallow, true);
  };
  // A scroll behind the menu (the page, the Settings dialog) would leave it where its element no longer is.
  const onScroll = (e: Event) => {
    if (!el.contains(e.target as Node)) close(true);
  };
  const onBlur = () => close(false);
  // A resize that changes the window's size (a resize event can come with none, such as a scale change).
  const onResize = () => {
    if (window.innerWidth !== W || window.innerHeight !== H) close(false);
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('scroll', onScroll, true);
  window.addEventListener('blur', onBlur);
  window.addEventListener('resize', onResize);
  el.addEventListener('mousedown', (e) => e.preventDefault());
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.vm-item');
    if (b) pick(b);
  });
  el.addEventListener('pointermove', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.vm-item:not([disabled])');
    if (b && b !== act) light(b, false);
  });
  el.addEventListener('pointerleave', () => light(null));
  el.addEventListener('contextmenu', (e) => e.preventDefault());

  // A dropdown lights its value, as Windows' own lists do; a menu opened by the mouse lights nothing until the
  // pointer or a key moves.
  const list = items();
  const on = list.find((b) => b.classList.contains('on')) ?? null;
  light(o.activate ? on ?? list[0] ?? null : listbox ? on : null);
  if (o.typed) for (const ch of o.typed) typeAhead(ch);
  const menu = { el, close, anchor };
  open = menu;
  return menu;
}

export interface DropdownOption {
  value: string;
  label: string;
  tip?: string;
}
export interface Dropdown {
  /** Shows the value the setting has now on the trigger. */
  sync(): void;
}

/**
 * A dropdown on a trigger button (`<button class="dd"><span class="dd-v"></span><svg ...i-down></button>`): a rounded
 * pill with the value and a chevron. A click, Enter, Space, Alt+Down, or an arrow opens its list with the value checked
 * and lit; a letter opens it and goes to the first name that starts with it. The trigger wears `data-value`.
 */
export function dropdown(btn: HTMLButtonElement, o: { label: string; options: DropdownOption[]; value: () => string; onChange: (value: string) => void }): Dropdown {
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  const sync = () => {
    const v = o.value();
    const opt = o.options.find((x) => x.value === v) ?? o.options[0];
    btn.dataset.value = opt?.value ?? '';
    btn.querySelector('.dd-v')!.textContent = opt?.label ?? '';
    btn.setAttribute('aria-label', `${o.label}: ${opt?.label ?? ''}`);
  };
  const show = (keyboard: boolean, typed?: string) => {
    const v = o.value();
    openMenu({
      under: btn,
      matchWidth: true,
      role: 'listbox',
      label: o.label,
      activate: keyboard,
      typed,
      items: o.options.map((x) => ({ id: x.value, label: x.label, tip: x.tip, checked: x.value === v })),
      onPick: (id) => {
        if (id !== o.value()) o.onChange(id);
        sync();
      },
    });
  };
  btn.addEventListener('click', () => (menuUnder(btn) ? closeMenu(true) : show(false)));
  btn.addEventListener('keydown', (e) => {
    if (menuUnder(btn)) return;
    if (['ArrowDown', 'ArrowUp'].includes(e.key) || ((e.key === 'Enter' || e.key === ' ') && !e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      show(true);
    } else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      show(true, e.key);
    }
  });
  sync();
  return { sync };
}
