// Opens the page that preview.mjs wrote (target/preview) in headless Chrome, drives it, and takes a screenshot at
// 1440x900 and scale 1.5. Chrome gets a throwaway profile, and a debugging port it picks itself.
//   node scripts/drive.mjs <out.png | -> ["<step>;;<step>..."] [wait-ms]
// Steps: click:<selector>, rclick:<selector>, hover:<selector>, wheel:<selector>:<deltaY>, key:<key> (ArrowDown,
// ArrowUp, Enter, Escape, or one letter), js:<expression> (its value is printed). Out "-" takes no screenshot.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'target', 'preview');
const [out = '-', steps = '', wait = '500'] = process.argv.slice(2);
const chrome = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((p) => p && existsSync(p));
if (!chrome) throw new Error('Chrome was not found: set CHROME to its path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The page's ES modules do not load from file://, so it is served, to this PC only.
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((req, res) => {
  const file = join(DIR, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(DIR + sep) || !existsSync(file) || statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const profile = mkdtempSync(join(tmpdir(), 'visor-drive-'));
const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
const exited = new Promise((r) => child.on('exit', r));
let ws;
try {
  let port;
  for (let i = 0; i < 80 && !port; i++) {
    try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim(); } catch { await sleep(150); }
  }
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result ?? {}); waiting.delete(d.id); };
  const cdp = (method, params = {}) => new Promise((r) => { const id = ++seq; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r.result?.value ?? r.exceptionDetails?.exception?.description;
  };
  const mouse = (type, [x, y], more = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, ...more });
  const at = (selector) => evaluate(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
  const click = async (selector, button, buttons) => {
    const p = await at(selector);
    await mouse('mouseMoved', p);
    await mouse('mousePressed', p, { button, buttons, clickCount: 1 });
    await mouse('mouseReleased', p, { button, buttons: 0, clickCount: 1 });
  };
  const actions = {
    click: (selector) => click(selector, 'left', 1),
    rclick: (selector) => click(selector, 'right', 2),
    hover: async (selector) => mouse('mouseMoved', await at(selector)),
    wheel: async (arg) => {
      const i = arg.lastIndexOf(':');
      const p = await at(arg.slice(0, i));
      await mouse('mouseMoved', p);
      await sleep(400);
      await mouse('mouseWheel', p, { deltaX: 0, deltaY: Number(arg.slice(i + 1)) });
    },
    key: async (key) => {
      const windowsVirtualKeyCode = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 }[key] || key.toUpperCase().charCodeAt(0);
      await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, windowsVirtualKeyCode });
      if (key.length === 1) await cdp('Input.dispatchKeyEvent', { type: 'char', key, text: key });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode });
    },
    js: async (expression) => console.log('js:', JSON.stringify(await evaluate(expression))),
  };

  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1.5, mobile: false });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/index.html` });
  await sleep(2500);
  for (const step of steps.split(';;').filter(Boolean)) {
    const i = step.indexOf(':');
    const act = actions[step.slice(0, i)];
    if (!act) throw new Error(`no such step: ${step}`);
    await act(step.slice(i + 1));
    await sleep(400);
  }
  await sleep(Number(wait));
  if (out !== '-') {
    writeFileSync(resolve(out), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    console.log(resolve(out));
  }
} finally {
  ws?.close();
  child.kill();
  await exited;
  server.close();
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the system clears its temp folder */ }
}
