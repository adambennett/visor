// Wires the page: the title bar, the buttons, the document's clicks, and the events from the app.
import { appWindow, invoke, listen } from './bridge.js';
import { copySection, copySelectionOrFile } from './copy.js';
import { wireContextMenus } from './ctxmenu.js';
import { $, svg, toast } from './dom.js';
import { editing, saveEdits } from './edit.js';
import { wireEditOps } from './editops.js';
import { syncFilesSoon, wireFiles } from './files.js';
import { wireFind } from './find.js';
import { onKey } from './hotkeys.js';
import { closeKeys, wireKeys } from './keys.js';
import { toggleMore } from './moremenu.js';
import { wirePeek } from './peek.js';
import { prefs } from './prefs.js';
import { wireQuick } from './quickopen.js';
import {
  app, current, docEl, fileChanged, filterOutline, followLink, goBack, markRead, onScroll, openTab, pickAndOpen,
  saveAll, scroller, scrollToHeading, showAllMarks,
} from './reader.js';
import { shownText, syncTicks, toggleGone, toggleRemovedWords } from './review.js';
import { closeSettings, wireSettings } from './settings.js';
import { wireSpell } from './spell.js';
import { wireStart } from './start.js';
import { wireTabs } from './tabstrip.js';
import { wireToolbar } from './toolbar.js';
import { wireTyping } from './typing.js';
import {
  change, cycleWidth, dragRuler, toggleFocus, toggleRail, wireFocusFade, wireStatusWheel, zoom,
} from './view.js';

async function syncMaxIcon() {
  const max = await appWindow.isMaximized();
  $('b-max').querySelector('use')!.setAttribute('href', max ? '#w-restore' : '#w-max');
  $('b-max').dataset.tip = max ? 'Restore' : 'Maximize';
}

function wireDoc() {
  docEl.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement;
    const pill = target.closest<HTMLElement>('.gone .pill');
    if (pill) {
      toggleGone(pill);
      syncTicks(true);
      return;
    }
    const section = target.closest<HTMLButtonElement>('.copy-section');
    if (section) {
      const h = section.closest<HTMLElement>('h1, h2, h3, h4, h5, h6');
      if (h) copySection(h, e.shiftKey);
      return;
    }
    const copy = target.closest<HTMLButtonElement>('.cp');
    if (copy) {
      // The code as it is now: without the words a review mark shows struck out.
      const pre = copy.closest('.code')?.querySelector('pre');
      const code = pre ? shownText(pre) : '';
      await navigator.clipboard.writeText(code.replace(/\n$/, ''));
      copy.classList.add('done');
      copy.innerHTML = `${svg('i-check')}Copied`;
      setTimeout(() => {
        copy.classList.remove('done');
        copy.innerHTML = `${svg('i-copy')}Copy`;
      }, 1400);
      return;
    }
    const a = target.closest<HTMLAnchorElement>('a[href]');
    if (!a) return;
    e.preventDefault();
    // Settings, "A link to a .md file opens": Here (Ctrl+click a new tab behind) or New tab (Ctrl+click here).
    if (prefs.linkOpens === 'tab') followLink(a, e.ctrlKey ? 'here' : e.shiftKey ? 'background' : 'front');
    else followLink(a, e.ctrlKey ? (e.shiftKey ? 'front' : 'background') : 'here');
  });
  docEl.addEventListener('mousedown', (e) => {
    if (e.button === 1 && (e.target as HTMLElement).closest('a[href]')) e.preventDefault();
  });
  docEl.addEventListener('auxclick', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
    if (e.button !== 1 || !a) return;
    e.preventDefault();
    followLink(a, 'background');
  });
}

/** Wires the page; resolves once the app's events are listened to, so no file sent from now on is missed. */
export async function wire() {
  $('b-min').addEventListener('click', () => appWindow.minimize());
  $('b-max').addEventListener('click', () => appWindow.toggleMaximize());
  $('b-close').addEventListener('click', () => appWindow.close());
  // However the window closes (the x, Alt+F4, the taskbar), the tabs and their places are saved first.
  appWindow.onCloseRequested(async (e: { preventDefault(): void }) => {
    // Edits not saved yet are saved first; when that fails, the window stays, with the bar that says why.
    if (!(await saveEdits())) {
      e.preventDefault();
      return;
    }
    await saveAll();
    // Keep running (Settings): the window hides, and Visor waits in the notification area for the next file. Only
    // when its icon is there: with no icon there would be no way back but launching it again, so it quits instead.
    if (prefs.keepRunning && (await invoke<boolean>('tray_ready').catch(() => false))) {
      e.preventDefault();
      closeSettings();
      closeKeys();
      await appWindow.hide();
    }
  });
  // Quit Visor from the icon's menu: save first, then quit (Rust quits anyway after three seconds).
  listen('tray-quit', async () => {
    // An edit being saved may take longer than the three seconds Rust waits: Visor waits for it, then quits itself.
    if (editing()) await invoke('hold_quit').catch(() => {});
    if (!(await saveEdits())) {
      await invoke('bring_forward');
      return;
    }
    await saveAll().catch(() => {});
    await invoke('quit_app');
  });
  $('b-rail').addEventListener('click', toggleRail);
  $('b-rail-hide').addEventListener('click', toggleRail);
  // Copy, as Ctrl+Shift+C: the selection, else the file. Its mousedown keeps the selection (and the focus).
  $('b-copy').addEventListener('mousedown', (e) => e.preventDefault());
  $('b-copy').addEventListener('click', () => current() && copySelectionOrFile());
  $('b-width').addEventListener('click', cycleWidth);
  $('b-focus').addEventListener('click', () => toggleFocus(true));
  $('b-focus-leave').addEventListener('click', () => toggleFocus(false));
  $('b-more').addEventListener('click', toggleMore);
  $('b-open').addEventListener('click', pickAndOpen);
  $('rb-read').addEventListener('click', () => markRead());
  $('rb-next').addEventListener('click', () => change(1));
  $('rb-prev').addEventListener('click', () => change(-1));
  $('rb-show').addEventListener('click', showAllMarks);
  $('rb-del').addEventListener('click', toggleRemovedWords);
  $('st-zoom').addEventListener('click', () => zoom(0));
  $('crumbs').addEventListener('click', () => {
    const d = current();
    if (d) invoke('reveal', { path: d.path }).catch((err) => toast(String(err)));
  });
  $('outline').addEventListener('click', (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>('.ol-item');
    if (item) scrollToHeading(Number(item.dataset.i));
  });
  $('ol-filter').addEventListener('input', filterOutline);
  $('ol-filter').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('outline').querySelector<HTMLElement>('.ol-item:not(.hide)')?.click();
    if (e.key === 'Escape') {
      ($('ol-filter') as HTMLInputElement).value = '';
      filterOutline();
      scroller.focus({ preventScroll: true });
    }
  });
  scroller.addEventListener('scroll', onScroll, { passive: true });
  $('ruler').addEventListener('pointerdown', dragRuler);
  window.addEventListener('resize', () => {
    onScroll();
    syncMaxIcon();
  });
  window.addEventListener('beforeunload', () => void saveAll());
  wireTabs();
  wireDoc();
  wireFiles();
  wireFind();
  wirePeek();
  wireQuick();
  wireStart();
  wireSettings();
  wireKeys();
  wireFocusFade();
  wireTyping();
  wireEditOps();
  wireToolbar();
  wireSpell();
  wireStatusWheel();
  document.addEventListener('keydown', onKey);
  // Mouse back and forward buttons.
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3) goBack(-1);
    if (e.button === 4) goBack(1);
  });
  // Right-clicks get Visor's own menus (ctxmenu.ts), never the browser's.
  wireContextMenus(() => {
    if (prefs.rail) toggleRail();
  });

  // Files from a second launch, a drop, or Explorer: each opens in a new tab, or switches to the tab that has it.
  syncMaxIcon();
  await Promise.all([
    listen<string[]>('open-files', async (e) => {
      for (const f of e.payload) await openTab(f);
    }),
    listen<string>('file-changed', (e) => {
      fileChanged(e.payload);
      syncFilesSoon();
    }),
    listen<number>('drop-ignored', () => toast('Visor opens Markdown files (.md, .markdown)')),
    listen('tauri://drag-enter', () => app.classList.add('drag-over')),
    listen('tauri://drag-leave', () => app.classList.remove('drag-over')),
    listen('tauri://drag-drop', () => app.classList.remove('drag-over')),
  ]);
}
