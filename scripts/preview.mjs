// Builds a browser preview of the page with a stand-in for Tauri, so the real ui/ can be looked at, or driven and
// screenshotted (drive.mjs), without the app. Writes target/preview/index.html; no file is changed from the page.
//   node scripts/preview.mjs <file.md> [more.md ...] [option ...]
//
// Each file opens in a tab, as if restored from the session. Options:
//   active=N             the tab shown (from 0)          top=PX      how far it is scrolled
//   changed=N            the Nth tab reports a save      unread=N    the Nth tab has changes not read yet
//   seen=<file.md>       the open tab's last-read copy: the page shows the review marks against it
//   paper, system, system-light, wide, full, norail      the theme, the width, and the side panel
//   prefs=<json>         any other setting               bar         the status bar stays open
//   pane=files           shows Files; marks=<name>:<new|chg|del>,... puts change dots on its files
//   find=<text>, quick=<text>, hover=N                   opens Find, Quick open, or the Nth link's card
//   settings, keys, edit                                 opens Settings or the keyboard map, or starts editing
//   start                the start screen (the files are the recent list); pins=<dir>;<dir> pins folders
//   default              Visor is the default .md app    dict=N      the reader's dictionary holds N words
//
// Folders, links, and spelling answer from the real files and dictionaries, as the app would.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const files = args.filter((a) => !a.includes('=') && existsSync(a)).map((a) => resolve(a));
const flags = args.filter((a) => a.includes('=') || !existsSync(a));
if (!files.length) throw new Error('usage: node scripts/preview.mjs <file.md> [more.md ...] [option ...]');
const flag = (name) => (flags.find((f) => f.startsWith(`${name}=`)) || '').split('=')[1];

const docs = {};
const bodies = {};
const activeIndex = Number(flag('active') || 0);
const seen = flag('seen') ? resolve(flag('seen')) : null;
for (const [i, path] of files.entries()) {
  const extra = seen && i === activeIndex ? [seen] : [];
  const rendered = JSON.parse(execFileSync('cargo', ['run', '-q', '-p', 'visor-core', '--example', 'dump', '--', path, ...extra], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }));
  rendered.review ??= null;
  rendered.version = String(i);
  rendered.readAt = Date.now() - 26 * 3600 * 1000;
  const text = readFileSync(path, 'utf8');
  const folders = dirname(path).split(sep).filter(Boolean).slice(1).slice(-4);
  docs[path.toLowerCase()] = { ...rendered, path, name: basename(path), dir: dirname(path), folders, modified: Date.now(), bytes: text.length, crlf: text.includes('\r\n') };
  bodies[path.toLowerCase()] = text.replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '');
}
// ---- Folders, indexes, and link cards, from the real files
const isMd = (n) => /\.(md|markdown|mdown|mkd)$/i.test(n);
const SKIP = /^(\.|\$)|^(node_modules|target|build|dist|out|bin|obj|__pycache__|venv)$/i;
const titleOf = (text) => (text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').match(/^# +(.+?)\s*#*\s*$/m) || [])[1]?.replace(/[`*]/g, '') ?? null;
const markFor = Object.fromEntries((flag('marks') || '').split(',').filter(Boolean).map((m) => m.split(':')).map(([n, k]) => [n.toLowerCase(), k]));
const foldersOf = (p, n) => dirname(p).split(sep).filter(Boolean).slice(1).slice(-n);
const entry = (path) => {
  const text = readFileSync(path, 'utf8').slice(0, 8192);
  return { path, name: basename(path), folders: foldersOf(path, 3), title: titleOf(text), modified: statSync(path).mtimeMs, mark: markFor[basename(path).toLowerCase()] ?? null };
};
const folders = {};
const indexes = {};
/** A folder that cannot be read (no access) lists as empty, as in the app. */
const readDir = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const listFolder = (dir) => {
  const items = readDir(dir);
  const subs = items.filter((e) => e.isDirectory() && !SKIP.test(e.name)).map((e) => ({ path: join(dir, e.name), name: e.name, count: readDir(join(dir, e.name)).filter((f) => f.isFile() && isMd(f.name)).length }));
  const fs = items.filter((e) => e.isFile() && isMd(e.name)).map((e) => entry(join(dir, e.name)));
  const by = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  const parent = dirname(dir) !== dir ? dirname(dir) : null;
  return { dir, name: basename(dir), parent, parentName: parent ? basename(parent) || parent : null, subs: subs.sort(by), files: fs.sort(by), more: false };
};
const indexFolder = (dir) => {
  const files = [];
  let level = [dir];
  for (let depth = 0; depth <= 5 && level.length && files.length < 3000; depth++) {
    const next = [];
    for (const d of level) {
      for (const e of readDir(d).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))) {
        if (e.isDirectory() && !SKIP.test(e.name)) next.push(join(d, e.name));
        else if (e.isFile() && isMd(e.name) && files.length < 3000) files.push({ ...entry(join(d, e.name)), mark: null });
      }
    }
    level = next;
  }
  return { files, more: files.length >= 3000 };
};
const slug = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
const peeks = {};
const peekFile = (path) => {
  const text = readFileSync(path, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const paras = text.split(/\r?\n\s*\r?\n/).map((b) => b.trim()).filter((b) => b && !/^(#|[-*+] |\d+\. |>|\||```|~~~|<)/.test(b) && b.split(/\s+/).length >= 3);
  let summary = paras[0] ? paras[0].replace(/\s+/g, ' ').replace(/[`*_]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') : null;
  if (summary && summary.length > 260) summary = summary.slice(0, 260).replace(/\s+\S*$/, '') + '…';
  const used = {};
  const sections = [...text.matchAll(/^## +(.+?)\s*#*\s*$/gm)].slice(0, 8).map((m) => { const t = m[1].replace(/[`*]/g, ''); let id = slug(t); if (used[id] !== undefined) id = `${id}-${++used[id]}`; else used[id] = 0; return { text: t, id }; });
  return { path, name: basename(path), folders: foldersOf(path, 2), modified: statSync(path).mtimeMs, mark: markFor[basename(path).toLowerCase()] ?? null, read: true, title: titleOf(text), summary, sections };
};
for (const path of files) {
  const dir = dirname(path);
  folders[dir.toLowerCase()] ??= listFolder(dir);
  indexes[dir.toLowerCase()] ??= indexFolder(dir);
  for (const f of folders[dir.toLowerCase()].files) peeks[f.path.toLowerCase()] ??= peekFile(f.path);
  for (const m of readFileSync(path, 'utf8').matchAll(/\]\(([^)#\s]+\.md)(#[^)]*)?\)/gi)) {
    const target = resolve(dir, decodeURIComponent(m[1]));
    if (existsSync(target)) peeks[target.toLowerCase()] ??= peekFile(target);
  }
}

// ---- Spell check, from the real dictionaries (words typed in the preview later count as spelled right).
const allWords = [...new Set(Object.values(bodies).flatMap((b) => b.match(/[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*/gu) || []))];
const spell = {};
for (const lang of ['en-US', 'en-GB']) {
  const r = JSON.parse(execFileSync('cargo', ['run', '-q', '-p', 'visor-core', '--example', 'spell', '--', lang], { cwd: root, encoding: 'utf8', input: allWords.join('\n'), maxBuffer: 64 << 20 }));
  spell[lang] = r;
}

const startScreen = flags.includes('start');
const session = startScreen ? { tabs: [], active: 0 } : { tabs: files.map((path, i) => ({ path, top: i === activeIndex ? Number(flag('top') || 0) : 0 })), active: activeIndex };
const pinDirs = (flag('pins') || '').split(';').filter(Boolean).map((d) => resolve(d));
const pinStats = pinDirs.map((dir) => { const n = existsSync(dir) ? indexFolder(dir).files.length : 0; return { dir, name: basename(dir), folders: foldersOf(join(dir, 'x'), 3).slice(0, -1).slice(-2), exists: existsSync(dir), files: n, more: false, changed: Math.min(n, 3) }; });
const recent = files.map((path, i) => ({ path, name: basename(path), folders: foldersOf(path, 3), at: Date.now() - i * 5400_000, title: null }));
const unread = flag('unread');
const changed = flag('changed');
const prefs = { ...JSON.parse(args.find((a) => a.startsWith('prefs='))?.slice(6) || '{}'), theme: flags.includes('paper') ? 'paper' : flags.some((f) => f.startsWith('system')) ? 'system' : 'navy', width: flags.includes('full') ? 'full' : flags.includes('wide') ? 'wide' : 'comfortable', rail: !flags.includes('norail'), zoom: 100, pane: flag('pane') === 'files' ? 'files' : 'outline' };
const out = join(root, 'target', 'preview');
mkdirSync(out, { recursive: true });
for (const f of readdirSync(join(root, 'ui')).filter((f) => f.endsWith('.js') || f.endsWith('.css'))) copyFileSync(join(root, 'ui', f), join(out, f));
const json = (v) => JSON.stringify(v).split('<').join(String.fromCharCode(92) + 'u003c');
const shim = `<script>
const store = ${json({ settings: prefs, recent, pins: pinDirs, places: {} })};
const pinStats = ${json(pinStats)};
${flags.includes('system-light') ? "const mm = window.matchMedia; window.matchMedia = (q) => q.includes('prefers-color-scheme: dark') ? { matches: false, media: q, addEventListener() {}, removeEventListener() {} } : mm.call(window, q);" : ''}
const docs = ${json(docs)};
const bodies = ${json(bodies)};
const session = ${json(session)};
const folders = ${json(folders)};
const indexes = ${json(indexes)};
const peeks = ${json(peeks)};
const spell = ${json(spell)};
let ownWords = ${Number(flag('dict') || 0)};
const ok = (v) => Promise.resolve(v);
const win = { onCloseRequested: ok, setTitle: ok, show: ok, setFocus: ok, isMaximized: () => ok(false), minimize: ok, toggleMaximize: ok, close: ok };
const handlers = {};
const commands = {
  take_start_files: () => [],
  load_session: () => session,
  load: (a) => docs[a.path.toLowerCase()] ?? Promise.reject('Could not read ' + a.path),
  is_default: () => ${flags.includes('default')},
  mark_read: () => Date.now(),
  mark_read_file: () => Date.now(),
  // No file is renamed, and the clipboard is empty, in the preview.
  rename_file: (a) => Promise.reject('Renaming is not in the preview: ' + a.name),
  clipboard_text: () => '',
  list_folder: (a) => folders[a.dir.toLowerCase()] ?? Promise.reject('Could not list ' + a.dir),
  index_folder: (a) => indexes[a.dir.toLowerCase()] ?? { files: [], more: false },
  peek: (a) => peeks[a.path.toLowerCase()] ?? Promise.reject('Could not read ' + a.path),
  resolve_link: (a) => {
    const BS = String.fromCharCode(92);
    const [p, frag] = a.href.split('#');
    const parts = a.from.split(BS).slice(0, -1);
    for (const seg of decodeURIComponent(p).split(BS).join('/').split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); }
    const path = parts.join(BS);
    const kind = peeks[path.toLowerCase()] ? 'doc' : /[.](md|markdown)$/i.test(path) ? 'missing' : 'file';
    return { kind, path, fragment: frag ? decodeURIComponent(frag) : null };
  },
  load_store: () => store,
  save_store: () => null,
  source_text: (a) => Promise.reject('no source in the preview'),
  // Editing: the edits are spliced into the page's copy of the body (no file is written).
  edit_begin: (a) => ({ doc: docs[a.path.toLowerCase()], body: bodies[a.path.toLowerCase()] }),
  edit_end: () => null,
  disk_matches: () => true,
  save_edit: (a) => {
    const key = a.path.toLowerCase();
    const body = bodies[key].split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
    const starts = [0];
    for (let i = 0; i < body.length; i++) if (body[i] === String.fromCharCode(10)) starts.push(i + 1);
    const enc = new TextEncoder();
    const at = (p) => {
      if (p.line > starts.length) return body.length;
      const s = starts[p.line - 1];
      const e = p.line < starts.length ? starts[p.line] - 1 : body.length;
      let i = s;
      while (i < e && enc.encode(body.slice(s, i)).length < p.col - 1) i++;
      return i;
    };
    let out = body;
    for (const e of [...a.edits].reverse()) out = out.slice(0, at(e.from)) + e.text + out.slice(at(e.to));
    bodies[key] = out;
    const doc = { ...docs[key], version: String(Number(docs[key].version) + 100) };
    docs[key] = doc;
    return { doc, body: out, wrote: true };
  },
  pin_stats: (a) => a.dirs.map((d) => pinStats.find((p) => p.dir.toLowerCase() === d.toLowerCase()) ?? { dir: d, name: d, folders: [], exists: false, files: 0, more: false, changed: 0 }),
  settings_file: () => 'settings.json',
  spell_check: (a) => a.words.filter((w) => (spell[a.lang] || spell['en-US']).misspelled.includes(w)),
  spell_suggest: (a) => (spell[a.lang] || spell['en-US']).suggestions[a.word] || [],
  spell_dictionary: () => ({ path: 'dictionary.txt', words: ownWords }),
  spell_add: (a) => { for (const l in spell) spell[l].misspelled = spell[l].misspelled.filter((w) => w !== a.word); return ++ownWords; },
  spell_open_dictionary: () => null,
  unread: (a) => a.paths.length && !session.tabs.length ? a.paths.map((p, i) => i % 2 === 0) : a.paths.map((p) => ${unread ? `p.toLowerCase() === session.tabs[${Number(unread)}].path.toLowerCase()` : 'false'}),
};
window.__TAURI__ = {
  core: { invoke: (cmd, a) => ok(commands[cmd] ? commands[cmd](a) : null) },
  app: { getVersion: () => ok(${json(JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version)}) },
  window: { getCurrentWindow: () => win },
  event: { listen: (name, fn) => { (handlers[name] ||= []).push(fn); return ok(() => {}); } },
};
const drive = ${json({ find: flag('find') || null, quick: flag('quick') || null, hover: flag('hover') ?? null, settings: flags.includes('settings'), keys: flags.includes('keys'), edit: flags.includes('edit') })};
setTimeout(() => {
  if (drive.edit) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true }));
  if (drive.keys) document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true }));
  if (drive.settings) document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true }));
  if (drive.find !== null) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true })); const i = document.getElementById('find-in'); i.value = drive.find; i.dispatchEvent(new Event('input')); }
  if (drive.quick !== null) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true })); const i = document.getElementById('qo-in'); i.value = drive.quick; setTimeout(() => i.dispatchEvent(new Event('input')), 400); }
  if (drive.hover !== null) { const a = [...document.querySelectorAll('#doc a[href]')].filter((x) => /[.]md(#|$)/i.test(x.getAttribute('href')) && !/^[a-z]+:/i.test(x.getAttribute('href')))[Number(drive.hover)]; if (a) { a.scrollIntoView({ block: 'center' }); document.getElementById('scroller').scrollTop -= 160; setTimeout(() => a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })), 200); } }
}, 500);
${changed ? `setTimeout(() => (handlers['file-changed'] || []).forEach((fn) => fn({ payload: session.tabs[${Number(changed)}].path })), 300);` : ''}
</script>`;
// "bar" pins the status bar open, since a screenshot cannot hover the window's bottom edge.
const pin = flags.includes('bar') ? '<style>.app { grid-template-rows: 48px minmax(0, 1fr) 32px !important; } .status { opacity: 1 !important; }</style>\n' : '';
const page = readFileSync(join(root, 'ui', 'index.html'), 'utf8');
const html = page.replace('<script type="module" src="reader.js"></script>', `${pin}${shim}\n<script type="module" src="reader.js"></script>`);
writeFileSync(join(out, 'index.html'), html);
console.log(join(out, 'index.html'));
