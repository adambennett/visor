// The start screen (no file open): the default-app banner, Open file, Quick open, and Open folder, your recent files
// with what changed since you read them, and pinned folders with their Markdown files and how many changed. A folder is
// pinned by Open folder, the pin in Files' header, or dropping it on the window; a tile opens Quick open over it.
import { invoke, listen } from './bridge.js';
import { $, svg, toast } from './dom.js';
import { ago, baseName, esc, samePath } from './format.js';
import { prefs, savePrefs } from './prefs.js';
import { openQuick, pins } from './quickopen.js';
import { openTab, type Recent } from './reader.js';
import { readStore, writeStore } from './store.js';
import { tileFor } from './tabs.js';

interface PinStat { dir: string; name: string; folders: string[]; exists: boolean; files: number; more: boolean; changed: number }

const app = $('app');
const onStart = () => app.classList.contains('s-start');
let drawing = 0;

export function renderStart() {
  const token = ++drawing;
  invoke<boolean>('is_default').then((isDefault) => {
    if (token === drawing) $('default-banner').hidden = isDefault || prefs.defaultDismissed;
  }).catch(() => {});
  renderRecent(token);
  renderPins(token);
}

function renderRecent(token: number) {
  const list = readStore<Recent[]>('recent', []);
  $('rec-n').textContent = String(list.length);
  $<HTMLButtonElement>('rec-clear').disabled = !list.length;
  const shown = list.slice(0, 12);
  $('recent').innerHTML = shown.length
    ? shown
        .map(
          (r) =>
            `<div class="rec" data-path="${esc(r.path)}" data-tip="${esc(r.path)}"><span class="ftile big ${tileFor(r.path)}">${svg('i-file')}</span><div><div class="t">${esc(r.name)}</div><div class="p">${esc(r.folders.slice(-3).join(' › '))}</div></div><div class="r">${ago(r.at)}<span class="chg" hidden><i></i>Changed since you read it</span></div></div>`,
        )
        .join('')
    : '<div class="empty">Files you open show here.</div>';
  if (!shown.length || !prefs.marks) return;
  invoke<boolean[]>('unread', { paths: shown.map((r) => r.path) })
    .then((flags) => {
      if (token !== drawing) return;
      $('recent').querySelectorAll<HTMLElement>('.rec').forEach((row, i) => {
        const chg = row.querySelector<HTMLElement>('.chg');
        if (chg) chg.hidden = !flags[i];
      });
    })
    .catch(() => {});
}

function tile(dir: string, s: PinStat | null): string {
  const name = s?.name ?? (baseName(dir.replace(/[\\/]+$/, '')) || dir);
  const where = s ? s.folders.map(esc).join(' › ') : '';
  const counts = !s
    ? '<span class="wait">Counting…</span>'
    : !s.exists
      ? '<span class="gone-pin">Folder not found</span>'
      : `<span>${s.files.toLocaleString()}${s.more ? '+' : ''} file${s.files === 1 ? '' : 's'}</span>${s.changed && prefs.marks ? `<b>${s.changed} changed</b>` : ''}`;
  return `<div class="pin${s && !s.exists ? ' missing' : ''}" data-dir="${esc(dir)}" data-tip="${esc(dir)}\nClick to find a file in it"><span class="ftile big ${tileFor(dir)}">${svg('i-folder')}</span><button class="unpin" type="button" data-unpin="${esc(dir)}" data-tip="Unpin">${svg('i-x')}</button><div class="t">${esc(name)}</div><div class="p">${where}</div><div class="c">${counts}</div></div>`;
}

async function renderPins(token: number) {
  const dirs = pins();
  const el = $('pins');
  $('pins-n').textContent = dirs.length ? String(dirs.length) : '';
  if (!dirs.length) {
    el.innerHTML = '<div class="empty">Pin the folders you read most: <b>Open folder</b> above, the pin in Files, or drop a folder on this window.</div>';
    return;
  }
  el.innerHTML = dirs.map((d) => tile(d, null)).join('');
  const stats = await invoke<PinStat[]>('pin_stats', { dirs }).catch(() => null);
  if (token !== drawing || !stats) return;
  el.innerHTML = stats.map((s, i) => tile(dirs[i], s)).join('');
}

export const isPinned = (dir: string) => pins().some((p) => samePath(p, dir));

export function pin(dir: string) {
  const list = pins();
  if (!list.some((p) => samePath(p, dir))) {
    list.push(dir);
    writeStore('pins', list);
    toast(`Pinned ${baseName(dir)} to the start screen`);
  }
  if (onStart()) renderStart();
}

export function unpin(dir: string) {
  writeStore('pins', pins().filter((p) => !samePath(p, dir)));
  toast(`Unpinned ${baseName(dir)}`);
  if (onStart()) renderStart();
}

/** Open folder: pick a folder, pin it, and find a file in it with Quick open. */
async function openFolder() {
  const dir = await invoke<string | null>('pick_folder').catch(() => null);
  if (!dir) return;
  pin(dir);
  openQuick(dir);
}

export function wireStart() {
  $('b-open-folder').addEventListener('click', openFolder);
  $('pins').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const x = t.closest<HTMLElement>('[data-unpin]');
    if (x) return unpin(x.dataset.unpin!);
    const p = t.closest<HTMLElement>('.pin');
    if (p?.dataset.dir && !p.classList.contains('missing')) openQuick(p.dataset.dir);
  });
  $('rec-clear').addEventListener('click', () => {
    writeStore('recent', []);
    renderStart();
  });
  $('recent').addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.rec');
    if (row?.dataset.path) openTab(row.dataset.path);
  });
  $('b-make-default').addEventListener('click', () => invoke('open_default_apps').catch((err) => toast(String(err))));
  $('b-not-now').addEventListener('click', () => {
    prefs.defaultDismissed = true;
    savePrefs();
    $('default-banner').hidden = true;
  });
  // A folder dropped on the window.
  listen<string[]>('pin-folders', (e) => e.payload.forEach(pin));
}
