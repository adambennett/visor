// The Settings dialog (Ctrl+, or the `...` menu): one small dialog, saved as you change it, in
// %LOCALAPPDATA%\Visor\settings.json. Segmented buttons and switches carry `data-pref` (the setting's name) and set it
// directly; the fonts are dropdowns (menu.ts); what a change does beyond the look is in `effect`.
import { appVersion, invoke } from './bridge.js';
import { $, toast } from './dom.js';
import { syncFiles } from './files.js';
import { dropdown, type Dropdown } from './menu.js';
import { applyPrefs, CODE_FONTS, defaults, prefs, type Prefs, savePrefs, TEXT_FONTS, textPx } from './prefs.js';
import { anchorNow, onScroll, redrawShown, reload, restore } from './reader.js';
import { editOwn, lang, LANG_NAMES, ownCount } from './spell.js';
import { renderStart } from './start.js';
import { readStore, writeStore } from './store.js';
import { renderTabs, state } from './tabs.js';
import { focusQuietly } from './tooltip.js';

const app = $('app');
export const settingsOpen = () => app.classList.contains('s-settings');

/** The text and code font dropdowns, and spelling's language. */
let fonts: Dropdown[] = [];

export function openSettings() {
  app.classList.add('s-settings');
  sync();
  refreshDefault();
  // The page's own focus, not a Tab: no tip for it.
  focusQuietly($('set-close'));
}

export function closeSettings() {
  if (!settingsOpen()) return;
  disarmReset();
  app.classList.remove('s-settings');
  $('scroller').focus({ preventScroll: true });
}

/** Shows the settings as they are (also after Ctrl+plus or Ctrl+Shift+W while it is open). */
function sync() {
  if (!settingsOpen()) return;
  const dlg = $('settings');
  dlg.querySelectorAll<HTMLElement>('.seg[data-pref]').forEach((seg) => {
    const v = String(prefs[seg.dataset.pref as keyof Prefs]);
    seg.querySelectorAll<HTMLElement>('button[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  });
  dlg.querySelectorAll<HTMLElement>('.tog[data-pref]').forEach((t) => {
    const on = !!prefs[t.dataset.pref as keyof Prefs];
    t.classList.toggle('on', on);
    t.setAttribute('aria-checked', String(on));
  });
  const size = $<HTMLInputElement>('set-size');
  size.value = String(prefs.zoom);
  size.style.setProperty('--fill', `${((prefs.zoom - 60) / 140) * 100}%`);
  $('set-size-v').textContent = `${textPx()} px`;
  fonts.forEach((f) => f.sync());
  $('set-theme-note').textContent = prefs.theme === 'system' ? `Follows Windows: ${app.classList.contains('paper') ? 'light, so Paper' : 'dark, so Navy'}` : '';
  const own = ownCount();
  $('set-dict-n').textContent = own ? `Your dictionary: ${own} word${own === 1 ? '' : 's'}` : 'Your dictionary: no words yet';
  const n = readStore<unknown[]>('recent', []).length;
  $('set-recent-n').textContent = n ? `${n} file${n === 1 ? '' : 's'} on the start screen` : 'None yet';
  $<HTMLButtonElement>('set-recent-clear').disabled = !n;
}

/** The default-app row: asked of Windows each time the dialog opens (or the window gets focus back). */
function refreshDefault() {
  invoke<boolean>('is_default').then((isDefault) => {
    $('set-default').innerHTML = isDefault
      ? '<span class="chip okc" data-tip="Windows opens .md files with Visor"><i></i>Visor</span>'
      : '<button class="btn small primary" type="button" data-act="default">Make Visor the default</button>';
  }).catch(() => {});
}

/** What a setting does beyond the look `applyPrefs` gives it. */
function effect(key: keyof Prefs, was: unknown) {
  if (key === 'marks') {
    redrawShown();
    renderTabs();
    syncFiles();
    if (app.classList.contains('s-start')) renderStart();
  } else if (key === 'live' && prefs.live && state.active?.stale) reload(false);
  else if (key === 'otherFiles') syncFiles();
  else if (key === 'keepRunning') {
    invoke('set_keep_running', { on: prefs.keepRunning }).catch((err) => {
      toast(String(err));
      prefs.keepRunning = !!was;
      savePrefs();
      sync();
    });
  }
}

/** Reset to defaults waits for a second click within three seconds; closing the dialog takes the first one back. */
let armed = 0;
function disarmReset() {
  clearTimeout(armed);
  armed = 0;
  $('set-reset-t').textContent = 'Reset to defaults';
  $('set-reset').classList.remove('armed');
}

/** The settings this dialog shows, which Reset to defaults puts back. */
const DIALOG_KEYS: (keyof Prefs)[] = [
  'theme', 'width', 'zoom', 'textFont', 'codeFont', 'spacing', 'live', 'marks', 'remember', 'linkOpens', 'otherFiles',
  'keepRunning', 'spell', 'spellWhen', 'spellLang',
];

/** Sets one setting: saved at once, shown at once, the reader kept on the same line when the text moves. */
export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  const was = prefs[key];
  if (was === value) return;
  const keep = anchorNow();
  prefs[key] = value;
  savePrefs();
  applyPrefs();
  if (['width', 'zoom', 'textFont', 'codeFont', 'spacing'].includes(key) && keep.id) restore(keep);
  onScroll();
  effect(key, was);
  sync();
}

export function wireSettings() {
  const dlg = $('settings');
  dlg.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const seg = t.closest<HTMLElement>('.seg[data-pref] button[data-v]');
    if (seg) {
      const key = seg.closest<HTMLElement>('.seg')!.dataset.pref as keyof Prefs;
      return setPref(key, seg.dataset.v as never);
    }
    const tog = t.closest<HTMLElement>('.tog[data-pref]');
    if (tog) {
      const key = tog.dataset.pref as keyof Prefs;
      return setPref(key, !prefs[key] as never);
    }
    if (t.closest('[data-act="default"]')) invoke('open_default_apps').catch((err) => toast(String(err)));
  });
  $('set-close').addEventListener('click', closeSettings);
  $('scrim').addEventListener('click', closeSettings);
  $<HTMLInputElement>('set-size').addEventListener('input', (e) => setPref('zoom', Number((e.target as HTMLInputElement).value)));
  const font = (id: string, label: string, list: Record<string, string>, key: 'textFont' | 'codeFont') =>
    dropdown($<HTMLButtonElement>(id), {
      label,
      options: Object.keys(list).map((name) => ({ value: name, label: name })),
      value: () => (prefs[key] in list ? prefs[key] : defaults[key]),
      onChange: (v) => setPref(key, v),
    });
  fonts = [font('set-text-font', 'Text font', TEXT_FONTS, 'textFont'), font('set-code-font', 'Code font', CODE_FONTS, 'codeFont')];
  fonts.push(dropdown($<HTMLButtonElement>('set-spell-lang'), {
    label: 'Spelling language',
    options: Object.entries(LANG_NAMES).map(([value, label]) => ({ value, label })),
    value: lang,
    onChange: (v) => setPref('spellLang', v as Prefs['spellLang']),
  }));
  $('set-dict-edit').addEventListener('click', editOwn);
  // A word added from the right-click menu (or the file read again) shows in the count.
  document.addEventListener('visor-spell', sync);
  // Esc closes the dialog (an open dropdown takes its own Esc first).
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSettings();
    }
  });
  $('set-recent-clear').addEventListener('click', () => {
    writeStore('recent', []);
    if (app.classList.contains('s-start')) renderStart();
    sync();
    toast('Recent files cleared');
  });
  // Reset to defaults: a second click within three seconds does it, so one stray click changes nothing.
  const reset = $<HTMLButtonElement>('set-reset');
  reset.addEventListener('click', () => {
    if (!armed) {
      $('set-reset-t').textContent = 'Click again to reset';
      reset.classList.add('armed');
      armed = window.setTimeout(disarmReset, 3000);
      return;
    }
    disarmReset();
    for (const key of DIALOG_KEYS) setPref(key, defaults[key] as never);
    toast('Settings reset to their defaults');
  });
  $('set-reveal').addEventListener('click', () =>
    invoke<string>('settings_file').then((path) => invoke('reveal', { path })).catch((err) => toast(String(err))),
  );
  // Whatever changes a setting outside the dialog (the title bar's buttons, keys) shows in it, and Windows' theme
  // switch reaches System.
  document.addEventListener('visor-prefs', sync);
  window.addEventListener('focus', () => settingsOpen() && refreshDefault());
  // The footer names the version the app itself reports (tauri.conf.json), never a number written here.
  appVersion().then((v) => ($('set-ver').textContent = `Visor ${v}`)).catch(() => {});
}
