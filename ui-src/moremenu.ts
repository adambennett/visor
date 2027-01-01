// The title bar's ... menu.
import { invoke } from './bridge.js';
import { $, toast } from './dom.js';
import { keysOpen, openKeys } from './keys.js';
import { closeMenu, type MenuEntry, menuUnder, openMenu } from './menu.js';
import { openQuick, quickOpen } from './quickopen.js';
import { app, current, markRead, pickAndOpen, reload, reopenClosed } from './reader.js';
import { openSettings, settingsOpen } from './settings.js';
import { change } from './view.js';

/** Whether Windows opens .md files with Visor, as last asked (the ... menu asks again each time it opens). */
let isDefault = false;
async function askDefault(): Promise<boolean> {
  // Asked of Windows (a registry read, a few tens of milliseconds); a slow answer falls back to the last one.
  const answer = invoke<boolean>('is_default').then((v) => (isDefault = v)).catch(() => isDefault);
  return Promise.race([answer, new Promise<boolean>((r) => setTimeout(() => r(isDefault), 400))]);
}

/** The ... menu's items. "Make Visor the default" shows only while Visor is not (Windows' choice can change while it
 *  runs, so it is asked each time the menu opens). */
function moreItems(visorIsDefault: boolean): MenuEntry[] {
  const none = !current();
  return [
    { id: 'open', label: 'Open file', icon: 'i-file', shortcut: 'Ctrl+O' },
    { id: 'quick', label: 'Quick open', icon: 'i-search', shortcut: 'Ctrl+P' },
    { id: 'reopen', label: 'Reopen closed tab', icon: 'i-back', shortcut: 'Ctrl+Shift+T' },
    'separator',
    { id: 'reload', label: 'Reload', icon: 'i-refresh', shortcut: 'F5', disabled: none },
    { id: 'mark-read', label: 'Mark as read', icon: 'i-check', disabled: none },
    { id: 'next-change', label: 'Next change', icon: 'i-diff', shortcut: 'F8', disabled: none },
    { id: 'reveal', label: 'Show in Explorer', icon: 'i-folder', disabled: none },
    { id: 'copy-path', label: 'Copy path', icon: 'i-copy', disabled: none },
    'separator',
    { id: 'settings', label: 'Settings', icon: 'i-sliders', shortcut: 'Ctrl+,' },
    { id: 'keys', label: 'Keyboard shortcuts', icon: 'i-keyboard', shortcut: 'Ctrl+/' },
    { id: 'default', label: 'Make Visor the default', icon: 'i-star', hidden: visorIsDefault, tip: "Opens Windows' Default apps, where one click makes Visor open .md files" },
  ];
}
let opening = false;
export async function toggleMore(e: MouseEvent) {
  const btn = $('b-more');
  if (menuUnder(btn)) return closeMenu(true);
  if (opening) return;
  opening = true;
  const visorIsDefault = await askDefault().finally(() => (opening = false));
  // Something else may have come up while Windows was asked (Settings, Quick open, the key map, Focus), or the window
  // lost the focus: then the menu stays shut.
  const busy = settingsOpen() || quickOpen() || keysOpen() || app.classList.contains('s-focus');
  if (busy || !document.hasFocus() || !btn.offsetParent) return;
  // Opened by the keyboard (Enter or Space: a click with no mouse count), it lights its first item.
  openMenu({ id: 'menu', under: btn, align: 'end', label: 'More', activate: e.detail === 0, items: moreItems(visorIsDefault), onPick: menuAction });
}
async function menuAction(act: string) {
  if (act === 'open') return pickAndOpen();
  if (act === 'quick') return openQuick();
  if (act === 'settings') return openSettings();
  if (act === 'keys') return openKeys();
  if (act === 'default') return invoke('open_default_apps').catch((err) => toast(String(err)));
  if (act === 'reopen') return reopenClosed();
  const d = current();
  if (!d) return toast('No file open');
  if (act === 'reload') return reload(false);
  if (act === 'mark-read') return markRead();
  if (act === 'next-change') return change(1);
  if (act === 'reveal') return invoke('reveal', { path: d.path }).catch((err) => toast(String(err)));
  if (act === 'copy-path') {
    await navigator.clipboard.writeText(d.path);
    toast('Path copied');
  }
}
