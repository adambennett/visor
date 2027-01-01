// Settings and what they change, before and after a restart; the start screen; and Keep running.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ROOT, T, active, alive, appHas, cdp, check, clickAt, doc, files, finish, js, key, open, palette, pick, quiet,
  quit, readData, relaunch, review, setTop, shows, sleep, tabs, uia, waitFor,
} from './harness.mjs';
import { writeSamples } from './samples.mjs';

const readSettings = () => readData('settings');
const tog = (pref) => clickAt(`#settings .tog[data-pref="${pref}"]`);
const seg = (pref, v) => clickAt(`#settings .seg[data-pref="${pref}"] button[data-v="${v}"]`);

writeSamples();
const main = await open(...['a', 'b', 'c', 'd', 'e'].map((n) => doc(`${n}.md`)));
// b has changed since it was read.
await clickAt('#tabs .tab:nth-child(2) .nm');
appendFileSync(doc('b.md'), '\n\nAdded later.\n');
await waitFor(async () => (await review()).nw === 1);
await key(',', { ctrl: true });
check(await appHas('s-settings'), 'Ctrl+, opens Settings');
const dlg = await js(`(() => { const s = document.getElementById('settings'); return { on: [...s.querySelectorAll('.seg button.on')].map(b => b.textContent).join(), togs: [...s.querySelectorAll('.tog')].map(t => t.dataset.pref + (t.classList.contains('on') ? '+' : '-')).join(), size: document.getElementById('set-size-v').textContent, fonts: document.getElementById('set-text-font').dataset.value + '/' + document.getElementById('set-code-font').dataset.value }; })()`);
check(dlg.on === 'Navy,Comfortable,Normal,While editing,Here' && dlg.togs === 'spell+,live+,marks+,remember+,otherFiles-,keepRunning-' && dlg.size === '16 px' && dlg.fonts === 'Segoe UI Variable/Cascadia Mono', 'Settings shows the defaults', JSON.stringify(dlg));
check((await js(`document.querySelectorAll('select').length`)) === 0, 'every dropdown is Visor\'s own, none the browser\'s');
const ver = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
const foot = await js(`document.getElementById('set-ver').textContent`);
check(foot === `Visor ${ver}`, 'the Settings footer says only Visor and the version the app reports', foot);
const footBtns = await js(`[...document.querySelectorAll('#settings .m-foot button')].map(b => { const cs = getComputedStyle(b); return { id: b.id, icon: !!b.querySelector('svg'), radius: parseFloat(cs.borderTopLeftRadius), border: cs.borderTopWidth, line: cs.textDecorationLine }; })`);
check(footBtns.length === 2 && footBtns.every((b) => b.icon && b.radius >= 14 && parseFloat(b.border) > 0 && b.line === 'none'), 'Reset to defaults and Show settings.json are rounded buttons with icons, not link text', JSON.stringify(footBtns));
await key('Escape');
check(!(await appHas('s-settings')), 'Esc closes Settings');
// Review marks off, then on, on tab b (it has marks).
await clickAt('#tabs .tab:nth-child(2) .nm');
let rv = await review();
check(rv.on, 'tab b shows its review marks');
await clickAt('#b-more');
await clickAt('#menu [data-id="settings"]');
check(await appHas('s-settings'), 'the ... menu opens Settings');
await tog('marks');
rv = await review();
const marksOff = { page: rv.on || rv.nw + rv.chg + rv.gone + rv.ticks + rv.dots, tabDots: (await tabs()).filter((t) => t.dot).map((t) => t.name).join() };
check(!marksOff.page && readSettings()?.marks === false, 'Review marks off: the bar, the marks, the ticks, and the Outline dots go, and settings.json says so', JSON.stringify(marksOff));
check(!marksOff.tabDots, 'and the tabs lose their change dots', marksOff.tabDots);
await tog('marks');
rv = await review();
check(rv.on && rv.nw >= 1 && readSettings()?.marks === true, 'Review marks on: they come back', rv.chips);
// Live reload off: a save gives the open tab a dot and leaves the page alone; F5 shows it.
await tog('live');
await key('Escape');
appendFileSync(doc('b.md'), '\n\nLIVE-OFF-EDIT made while live reload was off.\n');
await sleep(1500);
const liveOff = { page: await shows('LIVE-OFF-EDIT'), dot: (await tabs()).find((t) => t.name === 'b.md')?.dot, chip: await js(`document.getElementById('live').textContent`) };
check(!liveOff.page && liveOff.dot && liveOff.chip === 'Paused', 'Live reload off: a save leaves the page as it was, puts a dot on the tab, and the chip says Paused', JSON.stringify(liveOff));
await key('F5');
await waitFor(() => shows('LIVE-OFF-EDIT'));
check(await shows('LIVE-OFF-EDIT') && !(await tabs()).find((t) => t.name === 'b.md')?.dot, 'F5 shows the save and the dot goes');
await key(',', { ctrl: true });
await tog('live');
check(readSettings()?.live === true && (await js(`document.getElementById('live').textContent`)) === 'Live', 'Live reload on again');
// Themes: Paper, then System following what Windows says (emulated in this window only).
await seg('theme', 'paper');
check(await appHas('paper'), 'Theme: Paper turns the page light');
await seg('theme', 'system');
await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
await sleep(300);
const sysLight = await appHas('paper');
await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
await sleep(300);
const sysDark = !(await appHas('paper'));
check(sysLight && sysDark && readSettings()?.theme === 'system', 'Theme: System follows Windows (light is Paper, dark is Navy) as it switches', `${sysLight} ${sysDark}`);
check((await js(`document.getElementById('set-theme-note').textContent`)) === 'Follows Windows: dark, so Navy', 'and says which it is following');
await cdp('Emulation.setEmulatedMedia', { features: [] });
// The settings that survive the restart (checked in run 2): Paper, Wide, 20px text, Airy, Georgia, Consolas.
await seg('theme', 'paper');
await seg('width', 'wide');
await js(`(() => { const r = document.getElementById('set-size'); r.value = '120'; r.dispatchEvent(new Event('input')); })()`);
await seg('spacing', 'airy');
// The fonts are Visor's own dropdowns (ui-src/menu.ts), not native lists: a click opens the list with the value
// checked and lit; the arrows, a typed letter, and Enter pick; Esc and a click outside close it.
const dd = () => js(`(() => { const m = document.querySelector('.vmenu'); return m ? { role: m.getAttribute('role'), items: [...m.querySelectorAll('.vm-item')].map(b => b.textContent), on: m.querySelector('.vm-item.on')?.textContent, act: m.querySelector('.vm-item.act')?.textContent, focus: document.activeElement?.textContent, radius: getComputedStyle(m).borderTopLeftRadius, expanded: document.querySelector('[aria-expanded="true"]')?.id } : null; })()`);
await clickAt('#set-text-font');
let ddm = await dd();
check(ddm?.role === 'listbox' && ddm.items.join() === 'Segoe UI Variable,Segoe UI,Aptos,Calibri,Georgia,Cambria' && ddm.on === 'Segoe UI Variable' && ddm.act === 'Segoe UI Variable' && ddm.expanded === 'set-text-font' && ddm.radius === '12px', 'Text font: a click opens the rounded list with the value checked and lit', JSON.stringify(ddm));
await key('ArrowDown');
await key('ArrowDown');
ddm = await dd();
check(ddm?.act === 'Aptos' && ddm.focus === 'Aptos', 'Down walks the list', ddm?.act);
await key('Escape');
check(!(await dd()) && (await appHas('s-settings')) && (await js(`document.activeElement.id`)) === 'set-text-font' && readSettings()?.textFont !== 'Aptos', 'Esc closes the list (not Settings), changes nothing, and the focus is back on the dropdown');
await clickAt('#set-text-font');
await clickAt('#settings .m-head h2');
check(!(await dd()) && (await appHas('s-settings')), 'a click outside closes the list');
await clickAt('#set-text-font');
await key('g');
ddm = await dd();
check(ddm?.act === 'Georgia', 'typing a letter goes to the first font that starts with it', ddm?.act);
await key('Enter');
await sleep(300);
check(!(await dd()) && readSettings()?.textFont === 'Georgia' && (await js(`document.querySelector('#set-text-font .dd-v').textContent`)) === 'Georgia', 'Enter picks it: the list closes, the dropdown shows Georgia, and settings.json says so', readSettings()?.textFont);
// Code font by the keyboard alone: letters typed on the closed dropdown open it at the match.
await js(`document.getElementById('set-code-font').focus()`);
await key('c');
await key('o');
ddm = await dd();
check(ddm?.act === 'Consolas' && ddm.on === 'Cascadia Mono', 'letters typed on a closed dropdown open it and go to the match ("co": Consolas)', JSON.stringify(ddm));
await key('Enter');
await sleep(300);
check(readSettings()?.codeFont === 'Consolas' && (await js(`document.getElementById('set-code-font').dataset.value`)) === 'Consolas', 'and Enter picks it', readSettings()?.codeFont);
const look = await js(`(() => { const d = document.getElementById('doc'), cs = getComputedStyle(d); const code = d.querySelector('code'); return { w: document.getElementById('app').classList.contains('w-wide'), zoom: d.style.zoom, lh: cs.lineHeight, fs: cs.fontSize, font: cs.fontFamily, code: code ? getComputedStyle(code).fontFamily : '', px: document.getElementById('set-size-v').textContent, zoomChip: document.getElementById('st-zoom').textContent }; })()`);
check(look.w && look.zoom === '1.2' && look.px === '19 px' && look.zoomChip === '120%', 'Width and text size change the page (the slider keeps to steps of 10%: 19 px)', JSON.stringify(look));
check(look.font.startsWith('Georgia') && look.code.startsWith('Consolas') && Math.abs(parseFloat(look.lh) / parseFloat(look.fs) - 1.86) < 0.02, 'Text font, code font, and line spacing change the page', `${look.font} / ${look.code} / ${look.lh}`);
// A link to a .md file opens in a new tab.
await seg('linkOpens', 'tab');
await key('Escape');
await clickAt('#tabs .tab:nth-child(1) .nm');
await setTop(0);
await clickAt('#doc a[href="f.md"]');
await waitFor(async () => (await tabs()).length === 6);
const list = await tabs();
check(list.length === 6 && list[1].name === 'f.md' && list[1].on, 'Links open: New tab: a plain click opens the file in a new tab in front', list.map((t) => t.name + (t.on ? '*' : '')).join());
await key('w', { ctrl: true });
await clickAt('#tabs .tab:nth-child(1) .nm');
await key(',', { ctrl: true });
await seg('linkOpens', 'here');
// Files lists other files too.
writeFileSync(join(T, 'docs', 'notes.txt'), 'not Markdown');
await tog('otherFiles');
await key('Escape');
await clickAt('#railseg button[data-pane="files"]');
await waitFor(async () => (await files()).rows.includes('notes.txt'));
const pane = await files();
check(pane.rows[pane.rows.length - 1] === 'notes.txt' && pane.n === '6', 'Files shows other files too, after the Markdown ones (the count stays Markdown)', `${pane.rows.join()} (${pane.n})`);
// Pin the folder from Files' header.
await clickAt('#fl-head .pin-btn');
await sleep(400);
const pinsFile = JSON.parse(readFileSync(join(T, 'data', 'pins.json'), 'utf8'));
check(pinsFile.length === 1 && pinsFile[0].toLowerCase() === join(T, 'docs').toLowerCase() && (await js(`!!document.querySelector('#fl-head .pin-btn.on')`)), 'the pin in Files pins the folder (pins.json)', JSON.stringify(pinsFile));
await key(',', { ctrl: true });
await tog('otherFiles');
await key('Escape');
await clickAt('#railseg button[data-pane="outline"]');
rmSync(join(T, 'docs', 'notes.txt'));
check(['settings', 'recent', 'pins', 'places'].every((n) => readData(n)) && (await js('localStorage.length')) === 0, 'settings, recent files, pins, and places live in Visor\'s data folder, none in the page\'s storage');

// ---- After a restart the settings are as they were left
await sleep(700);
check(await quit(main), 'Visor quits');
const again = await open();
const kept = await js(`(() => { const a = document.getElementById('app'), d = document.getElementById('doc'), cs = getComputedStyle(d); return { paper: a.classList.contains('paper'), wide: a.classList.contains('w-wide'), zoom: d.style.zoom, font: cs.fontFamily, lh: parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) }; })()`);
check(kept.paper && kept.wide && kept.zoom === '1.2' && kept.font.startsWith('Georgia') && Math.abs(kept.lh - 1.86) < 0.02, 'after a restart: Paper, Wide, 120%, Georgia, and Airy are as left', JSON.stringify(kept));
await key(',', { ctrl: true });
const dialog = await js(`(() => { const s = document.getElementById('settings'); return { on: [...s.querySelectorAll('.seg button.on')].map(b => b.textContent).join(), text: document.querySelector('#set-text-font .dd-v').textContent, code: document.querySelector('#set-code-font .dd-v').textContent }; })()`);
check(dialog.on === 'Paper,Wide,Airy,While editing,Here' && dialog.text === 'Georgia' && dialog.code === 'Consolas', 'and the dialog shows them (the dropdowns too)', JSON.stringify(dialog));

await key('Escape');
// Reset to defaults in Settings (two clicks): the look goes back to Navy, Comfortable, 100%.
await key(',', { ctrl: true });
await clickAt('#set-reset');
const armed = await js(`document.getElementById('set-reset').textContent`);
await clickAt('#set-reset');
await sleep(400);
const after = readSettings();
const reset = await js(`(() => { const a = document.getElementById('app'); return { paper: a.classList.contains('paper'), wide: a.classList.contains('w-wide'), zoom: document.getElementById('doc').style.zoom }; })()`);
await key('Escape');
check(armed === 'Click again to reset' && after.theme === 'navy' && after.width === 'comfortable' && after.zoom === 100 && after.textFont === 'Segoe UI Variable' && !reset.paper && !reset.wide && reset.zoom === '1', 'Reset to defaults asks for a second click, then puts the look back and saves it', JSON.stringify({ armed, reset, theme: after.theme, width: after.width, zoom: after.zoom }));

// ---- The start screen: close every tab
await clickAt('#tabs .tab:nth-child(1) .nm');
const n0 = (await tabs()).length;
for (let i = 0; i < n0; i++) await key('w', { ctrl: true });
await waitFor(() => appHas('s-start'));
await waitFor(() => js(`!!document.querySelector('#pins .pin .c span') && !document.querySelector('#pins .pin .wait')`));
const start = await js(`(() => ({ pins: [...document.querySelectorAll('#pins .pin')].map(p => p.querySelector('.t').textContent + ':' + p.querySelector('.c').textContent), recent: [...document.querySelectorAll('#recent .rec .t')].map(e => e.textContent), chg: [...document.querySelectorAll('#recent .rec')].filter(r => !r.querySelector('.chg').hidden).map(r => r.querySelector('.t').textContent) }))()`);
await waitFor(async () => (await js(`[...document.querySelectorAll('#recent .rec .chg')].some(c => !c.hidden)`)));
const changed = await js(`[...document.querySelectorAll('#recent .rec')].filter(r => !r.querySelector('.chg').hidden).map(r => r.querySelector('.t').textContent)`);
check(start.pins.length === 1 && /^docs:\d+ files/.test(start.pins[0]), 'the start screen shows the pinned folder with its file count, after a restart', start.pins.join());
check(start.recent[0] === 'f.md' && start.recent.length >= 5, 'and the recent files, the last one opened first', start.recent.join());
check(changed.length >= 1 && changed.includes('b.md'), 'with "Changed since you read it" on the files that changed', changed.join());
await clickAt('#pins .pin .t');
await waitFor(async () => (await palette()).rows.length > 3);
const quick = await palette();
check(quick.open && quick.secs[0] === 'Pinned · docs' && quick.rows.some((r) => r.startsWith('a.md')), 'a pinned folder\'s tile opens Quick open over that folder', `${quick.secs.join()}: ${quick.rows.slice(0, 4).join()}`);
await key('Escape');

// ---- Keep running: the window's Close hides it, a second launch shows it again with the file.
await key(',', { ctrl: true });
await tog('keepRunning');
await key('Escape');
check(readSettings()?.keepRunning === true, 'Keep running is saved');
// Clicked in the page: UI Automation's press would give the window the keyboard, which is checked below.
await clickAt('#b-close');
await sleep(2000);
const shown = uia('shown', again.pid);
check(alive(again) && shown === 'hidden', 'Visor keeps running with its window hidden', `alive ${alive(again)}, ${shown}`);
await relaunch(doc('a.md'));
await waitFor(async () => (await active()) === 'a.md' && uia('shown', again.pid) === 'shown');
check((await active()) === 'a.md' && uia('shown', again.pid) === 'shown' && uia('title', again.pid).startsWith('Tab A'), 'a second launch shows the window again, with the file', uia('title', again.pid));
quiet(again, 'after a second launch');
await key(',', { ctrl: true });
await tog('keepRunning');
await key('Escape');
check(await quit(again), 'with Keep running off again, Close quits');
finish();
