// Visor's settings (the Settings dialog, the title bar's buttons, and keys), kept in %LOCALAPPDATA%\Visor\settings.json
// through store.ts, and how they show on the page.
import { $ } from './dom.js';
import { readStore, writeStore } from './store.js';

export interface Prefs {
  /** System follows Windows' app mode (dark: Navy, light: Paper). */
  theme: 'navy' | 'paper' | 'system';
  width: 'comfortable' | 'wide' | 'full';
  rail: boolean;
  /** Text size, in percent of 16px. */
  zoom: number;
  textFont: string;
  codeFont: string;
  spacing: 'tight' | 'normal' | 'airy';
  /** Redraw the open tab when its file is saved (off: a dot, and F5 shows it). */
  live: boolean;
  /** Review marks: what changed since you last read a file, on the page, the tabs, and in Files. */
  marks: boolean;
  /** Each file opens where you left it. */
  remember: boolean;
  /** A plain click on a link to a .md file: here (Ctrl+click a new tab), or a new tab (Ctrl+click here). */
  linkOpens: 'here' | 'tab';
  /** Files lists the folder's other files too (they open in their own app). */
  otherFiles: boolean;
  /** Closing the window hides it; Visor waits in the notification area. */
  keepRunning: boolean;
  /** "Not now" on the start screen's default-app banner. */
  defaultDismissed: boolean;
  /** Review marks show the words taken out of a changed block, struck through. */
  removedWords: boolean;
  /** The side panel's tab. */
  pane: 'outline' | 'files';
  /** Find's Match case and Whole word. */
  findCase: boolean;
  findWord: boolean;
  /** Spell check: red wavy lines under misspelled words (spell.ts). */
  spell: boolean;
  /** Marked while editing only, or while reading too. */
  spellWhen: 'editing' | 'always';
  /** The dictionary's language. */
  spellLang: 'en-US' | 'en-GB';
}

export const defaults: Readonly<Prefs> = {
  theme: 'navy', width: 'comfortable', rail: true, zoom: 100, textFont: 'Segoe UI Variable', codeFont: 'Cascadia Mono',
  spacing: 'normal', live: true, marks: true, remember: true, linkOpens: 'here',
  otherFiles: false, keepRunning: false, defaultDismissed: false, removedWords: true, pane: 'outline', findCase: false, findWord: false,
  spell: true, spellWhen: 'editing', spellLang: 'en-US',
};
export const prefs: Prefs = { ...defaults, ...readStore<Partial<Prefs>>('settings', {}) };
export const WIDTH_NAMES = { comfortable: 'Comfortable', wide: 'Wide', full: 'Full' } as const;

export const TEXT_FONTS: Record<string, string> = {
  'Segoe UI Variable': '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", sans-serif',
  'Segoe UI': '"Segoe UI", sans-serif',
  Aptos: 'Aptos, "Segoe UI Variable Text", "Segoe UI", sans-serif',
  Calibri: 'Calibri, "Segoe UI", sans-serif',
  Georgia: 'Georgia, Cambria, serif',
  Cambria: 'Cambria, Georgia, serif',
};
export const CODE_FONTS: Record<string, string> = {
  'Cascadia Mono': '"Cascadia Mono", Consolas, monospace',
  'Cascadia Code': '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
  Consolas: 'Consolas, "Cascadia Mono", monospace',
  'JetBrains Mono': '"JetBrains Mono", "Cascadia Mono", Consolas, monospace',
  'Courier New': '"Courier New", Consolas, monospace',
};
const SPACING = { tight: '1.5', normal: '1.68', airy: '1.86' } as const;

export function savePrefs() {
  writeStore('settings', prefs);
}

/** The text size in pixels, as the Settings slider shows it. */
export const textPx = () => Math.round((16 * prefs.zoom) / 100);

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
/** The theme on screen: System resolves to Navy or Paper by Windows' app mode. */
function shownTheme(): 'navy' | 'paper' {
  if (prefs.theme === 'system') return darkQuery.matches ? 'navy' : 'paper';
  return prefs.theme;
}
/** Windows switched between dark and light: System follows it at once. */
export function onSystemTheme(fn: () => void) {
  darkQuery.addEventListener('change', fn);
}

export function applyPrefs() {
  const app = $('app');
  const theme = shownTheme();
  app.classList.toggle('paper', theme === 'paper');
  app.classList.toggle('w-wide', prefs.width === 'wide');
  app.classList.toggle('w-full', prefs.width === 'full');
  app.classList.toggle('no-rail', !prefs.rail);
  app.classList.toggle('no-marks', !prefs.marks);
  app.classList.toggle('no-live', !prefs.live);
  const root = document.documentElement.style;
  root.setProperty('--text-font', TEXT_FONTS[prefs.textFont] ?? TEXT_FONTS[defaults.textFont]);
  root.setProperty('--mono', CODE_FONTS[prefs.codeFont] ?? CODE_FONTS[defaults.codeFont]);
  root.setProperty('--lh', SPACING[prefs.spacing] ?? SPACING.normal);
  $('doc').style.zoom = String(prefs.zoom / 100);
  $('st-zoom').textContent = `${prefs.zoom}%`;
  $('b-width').dataset.tip = `Reading width: ${WIDTH_NAMES[prefs.width]} (Ctrl+Shift+W)`;
  document.querySelectorAll<HTMLElement>('#railseg button').forEach((b) => b.classList.toggle('on', b.dataset.pane === prefs.pane));
  $('pane-outline').classList.toggle('on', prefs.pane === 'outline');
  $('pane-files').classList.toggle('on', prefs.pane === 'files');
  const railBtn = $('b-rail');
  railBtn.classList.toggle('on', prefs.rail);
  railBtn.dataset.tip = `${prefs.rail ? 'Hide' : 'Show'} the side panel (Ctrl+B)`;
  const live = $('live');
  live.classList.toggle('paused', !prefs.live);
  live.lastChild!.textContent = prefs.live ? 'Live' : 'Paused';
  live.dataset.tip = prefs.live
    ? 'Watching this file: a save from any program shows here at once'
    : 'Live reload is off (Settings): a save puts a dot on the tab, and F5 shows it';
  // The Settings dialog, when open, shows the change.
  document.dispatchEvent(new Event('visor-prefs'));
}
