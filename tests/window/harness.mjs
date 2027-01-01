// Drives one built Visor through its real window, for the checks beside this file. The page is read and driven through
// WebView2's debugging port (a port it picks itself, read from this run's own profile), the window itself through UI
// Automation (uia.ps1); never a screen capture. Each group of checks runs its own Visor: VISOR_INSTANCE, its data, and
// its WebView2 profile are the group's, under target/window-check/<group>, so groups can run side by side and an
// installed Visor that is open is never touched.
//
// Quiet by default: the window sits behind the others and never takes the keyboard (VISOR_TEST_QUIET), and the page is
// told it has focus, so you can keep working during a run. --loud shows it in front, with real focus.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GROUP = basename(process.argv[1], '.mjs');
const LOUD = process.argv.includes('--loud');
const EXE = process.argv.slice(2).find((a) => !a.startsWith('--')) || join(ROOT, 'target', 'release', 'visor.exe');
/** This group's own folder: `docs` for its scratch files, `data` for Visor's, `wv2` for the page's profile. */
export const T = join(ROOT, 'target', 'window-check', GROUP);
if (!existsSync(EXE)) throw new Error(`${EXE} is not there: build it first (scripts/build.ps1)`);
rmSync(T, { recursive: true, force: true });
mkdirSync(join(T, 'docs'), { recursive: true });
export const doc = (name) => join(T, 'docs', name);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn, ms = 4000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (await fn()) return true; await sleep(100); }
  return false;
}

// ---- Results
let passed = 0;
let failed = 0;
export function check(ok, what, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${extra ? ` (${extra})` : ''}`);
  if (ok) passed++; else failed++;
}
export function finish() {
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

// ---- The program
const env = {
  ...process.env, VISOR_INSTANCE: `test-${GROUP}`, VISOR_DATA_DIR: join(T, 'data'), WEBVIEW2_USER_DATA_FOLDER: join(T, 'wv2'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0', ...(LOUD ? {} : { VISOR_TEST_QUIET: '1' }),
};
const started = new Set();
// A check that throws must not leave its Visor running.
process.on('exit', () => { for (const p of started) if (alive(p)) p.kill(); });
export function launch(...files) {
  const p = spawn(EXE, files, { env, stdio: 'ignore' });
  started.add(p);
  return p;
}
export const alive = (proc) => proc.exitCode === null && proc.signalCode === null;
const exited = (proc, ms = 6000) => (alive(proc) ? new Promise((r) => { const t = setTimeout(() => r(false), ms); proc.on('exit', () => { clearTimeout(t); r(true); }); }) : true);
/** A second launch: it hands its files to the open window and quits. */
export async function relaunch(...files) { await exited(launch(...files), 15000); }
/** Starts Visor on these files, and waits for the last one's tab to be drawn in a window on screen. */
export async function open(...files) {
  const since = Date.now() - 1000;
  const proc = launch(...files);
  await connect(since);
  const last = files.length ? basename(files.at(-1)) : null;
  check(await waitFor(async () => (!last || (await active()) === last) && (await js(`!!document.querySelector('#doc h1')`)), 10000), 'the files are open');
  check(await waitFor(() => uia('shown', proc.pid) === 'shown', 8000), 'the window is on screen');
  quiet(proc, 'on start');
  return proc;
}
/** Closes the window by its own Close button; whether Visor then quit. */
export async function quit(proc) {
  const pressed = uia('close', proc.pid);
  const gone = await exited(proc, 15000);
  ws.close();
  if (pressed !== 'closed' || !gone) console.log(`note: the Close button: ${pressed || 'no answer'}; Visor ${gone ? 'quit' : 'is still running'}`);
  return pressed === 'closed' && gone;
}
export const uia = (action, pid) => spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', join(ROOT, 'tests', 'window', 'uia.ps1'), action, String(pid)], { encoding: 'utf8', timeout: 30000 }).stdout?.trim() ?? '';
/** Quiet runs: the window that has the keyboard is never this Visor's. */
export function quiet(proc, when) {
  if (LOUD) return;
  const front = uia('front', proc.pid);
  check(front !== String(proc.pid), `${when}, Visor did not take the keyboard`, front);
}
export function readData(name) { try { return JSON.parse(readFileSync(join(T, 'data', `${name}.json`), 'utf8')); } catch { return null; } }

// ---- The page, through its debugging port
let ws;
let seq = 0;
const waiting = new Map();
function portFile(dir) {
  if (!existsSync(dir)) return null;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.name === 'DevToolsActivePort') return p;
    if (e.isDirectory()) { const f = portFile(p); if (f) return f; }
  }
  return null;
}
async function connect(since) {
  for (let i = 0; i < 120; i++) {
    try {
      const pf = portFile(join(T, 'wv2'));
      if (!pf || statSync(pf).mtimeMs < since) throw new Error('no port yet');
      const port = readFileSync(pf, 'utf8').split('\n')[0].trim();
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === 'page' && /^https?:\/\/tauri\.localhost\//.test(t.url));
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
        if (!LOUD) await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
        return;
      }
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('Visor opened no debugging port');
}
export const cdp = (method, params = {}) => new Promise((r, j) => {
  const id = ++seq;
  const t = setTimeout(() => { waiting.delete(id); j(new Error(`${method}: no answer from the page in 20 s`)); }, 20000);
  waiting.set(id, (d) => { clearTimeout(t); r(d); });
  ws.send(JSON.stringify({ id, method, params }));
});
export async function js(expression) {
  const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
}

// ---- Keys and the mouse
const CODES = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, PageDown: 34, ArrowLeft: 37, ArrowDown: 40, Delete: 46, ',': 188, '.': 190, '/': 191, F1: 112, F3: 114, F5: 116, F8: 119 };
const PLACES = { ',': 'Comma', '/': 'Slash', '.': 'Period' };
export async function key(k, mods = {}) {
  const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.shift ? 8 : 0);
  const code = CODES[k] ?? k.toUpperCase().charCodeAt(0);
  const place = PLACES[k] ?? (/^[0-9]$/.test(k) ? `Digit${k}` : k.length === 1 ? `Key${k.toUpperCase()}` : k);
  const base = { modifiers, key: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, code: place, ...(k === 'Enter' ? { text: '\r' } : {}) };
  const press = async () => {
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  // Once in a while (a window just opened) the port's key never reaches the page. The page counts the keys it sees, so
  // one that got lost is sent again, once, and said.
  const seen = () => js(`(window.__keys ??= (window.addEventListener('keydown', () => window.__keys.n++, true), { n: 0 })).n`).catch(() => null);
  const before = await seen();
  await press();
  if (before !== null && (await seen()) === before) {
    console.log(`note: ${k} did not reach the page; sent again`);
    await sleep(300);
    await press();
  }
  await sleep(350);
}
/** Text put in at once, as an input method does. */
export const type = async (text) => { await cdp('Input.insertText', { text }); await sleep(500); };
export const mouse = (kind, x, y, more = {}) => cdp('Input.dispatchMouseEvent', { type: kind, x, y, ...more });
async function press(x, y, button = 'left', modifiers = 0) {
  await mouse('mouseMoved', x, y);
  await mouse('mousePressed', x, y, { button, buttons: { left: 1, right: 2, middle: 4 }[button], clickCount: 1, modifiers });
  await mouse('mouseReleased', x, y, { button, buttons: 0, clickCount: 1, modifiers });
}
export async function clickAt(selector, button = 'left', mods = {}) {
  const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.left + Math.min(8, b.width / 2), y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error(`no ${selector}`);
  await press(r.x, r.y, button, (mods.ctrl ? 2 : 0) | (mods.shift ? 8 : 0));
  await sleep(500);
}
/** Moves the pointer onto an element, after the scroll that brings it into view settles. */
export async function hover(selector) {
  await js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
  await sleep(400);
  const r = await js(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.left + Math.min(12, b.width / 2), y: b.top + b.height / 2 }; })()`);
  await mouse('mouseMoved', r.x, r.y);
}
/** A right-click on what `expr` gives: an element, or a Range for the selection. */
export async function rclick(expr) {
  const r = await js(`(() => { const e = ${expr}; if (!e) return null; e.scrollIntoView?.({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.left + Math.min(20, b.width / 2), y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error(`nothing at ${expr}`);
  await sleep(250);
  await press(r.x, r.y, 'right');
  await sleep(400);
}
export const menuIds = () => js(`[...document.querySelectorAll('#ctx-menu .vm-item')].map((b) => b.dataset.id + (b.disabled ? ':off' : ''))`);
export const pick = (id) => clickAt(`#ctx-menu .vm-item[data-id="${id}"]`);

// ---- What the page shows
/** The first of `sel` that holds `text`, as an expression for the page. */
export const el = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.includes(${JSON.stringify(text)}))`;
export const tabEl = (name) => `[...document.querySelectorAll('#tabs .tab')].find((t) => t.querySelector('.nm').textContent === ${JSON.stringify(name)})`;
export const tabs = () => js(`[...document.querySelectorAll('#tabs .tab')].map(t => ({ name: t.querySelector('.nm').textContent, on: t.classList.contains('on'), dot: !!t.querySelector('.tdot') }))`);
export const names = async () => (await tabs()).map((t) => t.name);
export const active = async () => (await tabs()).find((t) => t.on)?.name;
export const top = () => js(`Math.round(document.getElementById('scroller').scrollTop)`);
export const setTop = async (v) => { await js(`document.getElementById('scroller').scrollTop = ${v}`); await sleep(600); };
export const appHas = (cls) => js(`document.getElementById('app').classList.contains(${JSON.stringify(cls)})`);
export const editing = () => appHas('s-editing');
export const shows = (text) => js(`document.getElementById('doc').textContent.includes(${JSON.stringify(text)})`);
export const toastText = () => js(`(() => { const t = document.getElementById('toast'); return t.hidden ? '' : t.textContent; })()`);
export const review = () => js(`(() => { const d = document.getElementById('doc'); return {
  on: document.getElementById('app').classList.contains('s-review'),
  title: document.getElementById('rb-title').textContent,
  chips: document.getElementById('rb-chips').textContent,
  sub: document.getElementById('rb-sub').textContent,
  nw: d.querySelectorAll('.mk-new').length, chg: d.querySelectorAll('.mk-chg').length, gone: d.querySelectorAll('.gone').length,
  ins: [...d.querySelectorAll('ins.w')].map(e => e.textContent).join('|'), del: [...d.querySelectorAll('del.w')].map(e => e.textContent).join('|'),
  ticks: document.querySelectorAll('#ruler .tk').length, dots: document.querySelectorAll('#outline .cdot').length,
  newText: [...d.querySelectorAll('.mk-new')].map(e => e.textContent.trim().slice(0, 20)).join('|') }; })()`);
export const files = () => js(`(() => ({ pane: document.getElementById('pane-files').classList.contains('on'),
  head: document.getElementById('fl-head').textContent.trim(), n: document.getElementById('files-n').textContent,
  rows: [...document.querySelectorAll('#files .fl-item')].map(r => (r.classList.contains('dir') ? '/' : '') + r.querySelector('.nm').textContent + (r.querySelector('.cdot') ? '*' + r.querySelector('.cdot').className.split(' ')[1] : '') + (r.classList.contains('on') ? '!' : '')),
  foot: document.getElementById('fl-count').textContent + ' | ' + document.getElementById('fl-changed').textContent }))()`);
export const palette = () => js(`(() => ({ open: document.getElementById('app').classList.contains('s-palette'), focus: document.activeElement?.id,
  rows: [...document.querySelectorAll('#qo-list .pal-row')].map(r => r.querySelector('.t').textContent + (r.classList.contains('on') ? '!' : '')),
  secs: [...document.querySelectorAll('#qo-list .pal-sec')].map(s => s.textContent) }))()`);
/** Puts the caret before or after `text` in an element that holds it, at the element's end, or selects the text. */
export const place = (sel, text, how = 'after') => js(`(() => {
  const el = ${el(sel, text)};
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  const nodes = []; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) nodes.push(n);
  const how = ${JSON.stringify(how)}, text = ${JSON.stringify(text)};
  const r = document.createRange();
  if (how === 'end') {
    const last = nodes.filter((x) => x.nodeValue.trim()).pop();
    r.setStart(last, last.nodeValue.replace(/\\s+$/, '').length);
  } else {
    const hit = nodes.find((x) => x.nodeValue.includes(text));
    if (!hit) return false;
    const i = hit.nodeValue.indexOf(text);
    r.setStart(hit, how === 'after' ? i + text.length : i);
    if (how === 'select') r.setEnd(hit, i + text.length);
  }
  if (how !== 'select') r.collapse(true);
  if (document.getElementById('app').classList.contains('s-editing')) document.getElementById('doc').focus({ preventScroll: true });
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  return true;
})()`);

// ---- The clipboard. There is one for the whole machine, so groups running side by side take turns with it.
const LOCK = join(ROOT, 'target', 'window-check', 'clipboard.lock');
const clip = (html) => spawnSync('powershell', ['-NoProfile', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard ${html ? '-TextFormatType Html' : ''} | Out-String`], { encoding: 'utf8' }).stdout;
/** Windows' HTML format wraps a copy in fragment markers, and WebView2 writes it as a whole page: the part inside both. */
function fragment(h) {
  const f = (h.match(/<!--StartFragment-->([\s\S]*)<!--EndFragment-->/) || [, h])[1];
  return (f.match(/<body[^>]*>([\s\S]*)<\/body>/) || [, f])[1];
}
/** Does something that copies, and reads back what other programs would paste: clean HTML, and plain text. */
export async function copied(action) {
  await waitFor(() => { try { mkdirSync(LOCK); return true; } catch { return false; } }, 30000);
  try {
    await action();
    await sleep(500);
    return { toast: await toastText(), html: fragment(clip(true) ?? ''), text: clip(false) ?? '' };
  } finally {
    try { rmdirSync(LOCK); } catch { /* not ours any more */ }
  }
}
