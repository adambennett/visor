// Copy (read back from the clipboard), the title bar, the ... menu, the status bar's wheel, the keyboard map, and
// dragging a tab.
import { appendFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ROOT, active, appHas, check, clickAt, copied, doc, finish, js, key, mouse, names, open, palette, place, quit,
  readData, relaunch, review, setTop, sleep, tabs, top, waitFor,
} from './harness.mjs';
import { bigDoc, writeSamples } from './samples.mjs';

writeSamples();
copyFileSync(join(ROOT, 'tests', 'fixtures', 'copy.md'), doc('copy.md'));
const main = await open(...['a', 'b', 'c', 'd', 'copy'].map((n) => doc(`${n}.md`)));
await clickAt('#tabs .tab:nth-child(2) .nm');
appendFileSync(doc('b.md'), '\n\nADDED-LATER after it was read.\n');
await waitFor(async () => (await review()).nw === 1);
await clickAt('#tabs .tab:nth-child(5) .nm');

// ---- Copy. Whatever is copied carries none of Visor's own look.
const clean = (html) => !/\s(style|class|id|data-[\w-]+)=|<svg|<button/i.test(html);
const unselect = () => js('getSelection().removeAllRanges()');
const section = '#doc h2#watering-plan .copy-section';
let c = await copied(() => clickAt(section));
check(c.toast === 'Copied the section', 'the section button says what it copied', c.toast);
check(clean(c.html), 'the HTML has no style, class, id, or data- attributes and no buttons');
check(!c.html.includes('Watering plan') && c.html.includes('<strong>Short answer:</strong>') && !c.html.includes('Notes for later'), 'the section comes without its heading, down to the next h2', c.html.slice(0, 120));
check(c.html.includes('<code>garden.timer</code>') && c.html.includes('<del>an old word</del>') && c.html.includes('<a href="https://example.com/help">web link</a>') && c.html.includes('another file') && !c.html.includes('other.md'), 'inline code, strikethrough, a web link with its address, a local link as its text');
check(/<blockquote>\s*<p><strong>Warning:<\/strong>/.test(c.html) && /<table>[\s\S]*<th>Step<\/th>/.test(c.html) && c.html.includes('<li>[x] Done task</li>') && c.html.includes('<li>[ ] Open task</li>'), 'the alert as a blockquote with a bold label, the table, and tasks as [x] and [ ]');
check(c.html.includes('<h3>The detail under it</h3>') && /<ol>\s*<li>Numbered one/.test(c.html), 'an h3 under it comes along');
check(c.text.trim().startsWith('**Short answer:**') && c.text.includes('> [!WARNING]') && !c.text.includes('## Watering plan'), 'the plain text beside it is the section\'s Markdown', c.text.trim().slice(0, 40));
c = await copied(() => clickAt(section, 'left', { shift: true }));
check(/^\s*<h2>Watering plan<\/h2>/.test(c.html) && c.toast === 'Copied the section, with its heading', 'Shift+click takes the heading along', c.toast);
await unselect();
c = await copied(() => key('c', { ctrl: true, shift: true }));
check(c.toast === 'Copied the whole file' && c.html.includes('<h1>Sample: copying with clean formatting</h1>') && /<pre><code>SELECT id FROM plant/.test(c.html), 'Ctrl+Shift+C with no selection copies the whole file, code as plain pre and code', c.toast);
check(clean(c.html) && !c.html.includes('copy-sample') && !c.text.includes('copy-sample') && c.text.trim().startsWith('# Sample'), 'without the front matter');
await place('#doc p', 'Plain closing line.', 'select');
c = await copied(() => key('c', { ctrl: true, shift: true }));
check(c.toast === 'Copied the selection' && c.html.trim() === 'Plain closing line.' && c.text.trim() === 'Plain closing line.', 'with a selection it copies just that', c.html.trim());
// The title bar's button, on a page with review marks.
await unselect();
await clickAt('#tabs .tab:nth-child(2) .nm');
c = await copied(() => clickAt('#b-copy'));
check((await review()).on && c.html.includes('ADDED-LATER') && clean(c.html) && !/<ins|<mark/.test(c.html) && c.toast === 'Copied the whole file', 'a page with review marks is copied without them', c.toast);
await clickAt('#tabs .tab:nth-child(1) .nm');
await place('#doc p', 'A link to', 'select');
c = await copied(() => clickAt('#b-copy'));
check(c.toast === 'Copied the selection' && c.html.trim().startsWith('A link to') && c.text.trim() === 'A link to', 'the title bar\'s button keeps the selection and copies it', c.text.trim());
await unselect();

// ---- The title bar and the ... menu
// "Make Visor the default" shows only while it is not (this PC's choice is read, never changed).
await clickAt('#b-more');
const more = await js(`(() => { const m = document.getElementById('menu'); return m ? { cls: m.className, ids: [...m.querySelectorAll('.vm-item')].map(b => b.dataset.id), text: m.textContent } : null; })()`);
const visorDefault = await js(`window.__TAURI__.core.invoke('is_default')`);
check(more?.cls === 'vmenu' && ['open', 'quick', 'settings', 'keys'].every((id) => more.ids.includes(id)), 'the ... menu is the shared menu (the same card as the dropdowns)', more?.ids.join());
check(more.ids.includes('default') === !visorDefault, `"Make Visor the default" ${visorDefault ? 'is hidden: Visor is the default here' : 'shows: Visor is not the default here'}`, `is_default ${visorDefault}`);
await key('ArrowDown');
const mAct = await js(`document.querySelector('#menu .vm-item.act')?.dataset.id`);
await key('Escape');
check(mAct === 'open' && !(await js(`!!document.getElementById('menu')`)) && (await js(`document.activeElement.id`)) === 'b-more', 'the menu takes the arrows, and Esc closes it with the focus back on ...', mAct);
// The wheel over the status bar (shown while the pointer is on it) scrolls the page, and the place it shows moves.
await clickAt('#tabs .tab:nth-child(2) .nm');
await setTop(400);
const winH = await js('window.innerHeight');
const sbX = await js(`Math.round(document.getElementById('crumbs').getBoundingClientRect().right + 60)`);
await mouse('mouseMoved', sbX, winH - 4);
await sleep(700);
const sb0 = await js(`({ top: Math.round(document.getElementById('scroller').scrollTop), pct: document.getElementById('st-pct').textContent, h: Math.round(document.querySelector('.status').getBoundingClientRect().height), under: document.elementFromPoint(${sbX}, window.innerHeight - 10)?.closest('.status') ? 'status' : 'other' })`);
await mouse('mouseWheel', sbX, winH - 10, { deltaX: 0, deltaY: 400 });
await sleep(900);
await mouse('mouseWheel', sbX, winH - 10, { deltaX: 0, deltaY: 400 });
await sleep(900);
const sb1 = await js(`({ top: Math.round(document.getElementById('scroller').scrollTop), pct: document.getElementById('st-pct').textContent, h: Math.round(document.querySelector('.status').getBoundingClientRect().height) })`);
check(sb0.under === 'status' && sb0.h === 32 && sb1.h === 32 && sb1.top - sb0.top > 200 && sb1.pct !== sb0.pct, 'the wheel over the open status bar (still open) scrolls the page, two turns, and the percentage moves', `${JSON.stringify(sb0)} -> ${JSON.stringify(sb1)}`);
// The same turn over the page, for comparison.
await mouse('mouseMoved', 900, 400);
await sleep(200);
const pg0 = await top();
await mouse('mouseWheel', 900, 400, { deltaX: 0, deltaY: 400 });
await sleep(900);
const pg1 = await top();
check(Math.abs((pg1 - pg0) - (sb1.top - sb0.top) / 2) <= 4, 'one turn over the status bar goes as far as one over the page', `page ${pg1 - pg0}px, status bar ${(sb1.top - sb0.top) / 2}px a turn`);

// ---- The keyboard map
await key('/', { ctrl: true });
const km = await js(`(() => ({ open: document.getElementById('app').classList.contains('s-keys'), groups: [...document.querySelectorAll('#km-body .grp h3')].map(h => h.textContent), text: document.getElementById('km-body').textContent }))()`);
check(km.open && km.groups.join() === 'Files and tabs,Reading,Links and doing,Editing,Blocks and tables,Spelling' && km.text.includes('Bold and italic') && km.text.includes('Ctrl+Alt+T') && km.text.includes('In a table: next and previous cell'), 'Ctrl+/ opens the keyboard map with its groups', km.groups.join());
await key('Escape');
check(!(await appHas('s-keys')), 'Esc closes the keyboard map');
await key('F1');
const kmF1 = await appHas('s-keys');
await key('F1');
check(kmF1 && !(await appHas('s-keys')), 'F1 opens and closes it');
await clickAt('#b-more');
await clickAt('#menu [data-id="keys"]');
check(await appHas('s-keys'), 'the ... menu opens it (Keyboard shortcuts)');
await key('Escape');

// Visor does not print: the browser's own keys for it do nothing.
await js('(() => { window.__prints = 0; window.print = () => { window.__prints++; }; })()');
await key('p', { ctrl: true, shift: true });
check((await js('window.__prints')) === 0 && !(await palette()).open, 'Ctrl+Shift+P does nothing');

// ---- A big file, and code colors
writeFileSync(doc('big.md'), bigDoc(325));
const started = Date.now();
await relaunch(doc('big.md'));
await waitFor(async () => (await active()) === 'big.md' && (await js(`document.querySelector('#doc h1')?.textContent`)) === 'Big file', 8000);
const took = Date.now() - started;
check(took < 4000, 'a 325 KB file is open in a new tab within 4 s', `${took} ms`);
copyFileSync(join(ROOT, 'crates', 'visor-core', 'tests', 'snapshots', 'code.md'), doc('code.md'));
await relaunch(doc('code.md'));
await waitFor(async () => (await active()) === 'code.md');
const ps = await js(`(() => { const c = document.querySelector('#doc code.language-powershell'); return c ? { fn: c.querySelectorAll('.support.function').length, v: c.querySelectorAll('.variable.other').length, cm: c.querySelectorAll('.comment').length, color: getComputedStyle(c.querySelector('.support.function')).color } : null; })()`);
check(ps && ps.fn >= 3 && ps.v >= 4 && ps.cm >= 1 && ps.color === 'rgb(169, 189, 255)', 'a powershell block is colored (cmdlets, variables, comments)', JSON.stringify(ps));

// ---- Dragging a tab
const order = async () => (await names()).join();
const before = await order();
const dragTab = async (from, to) => {
  const pos = await js(`(() => { const els = [...document.querySelectorAll('#tabs .tab')]; const a = els[${from}].getBoundingClientRect(), b = els[${to}].getBoundingClientRect(); return { x1: a.left + a.width / 2, y: a.top + a.height / 2, x2: ${to > from ? 'b.right - 4' : 'b.left + 4'} }; })()`);
  await mouse('mouseMoved', pos.x1, pos.y);
  await mouse('mousePressed', pos.x1, pos.y, { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', pos.x1 + ((pos.x2 - pos.x1) * i) / 12, pos.y, { button: 'left', buttons: 1 }); await sleep(30); }
  await mouse('mouseReleased', pos.x2, pos.y, { button: 'left', buttons: 0, clickCount: 1 });
  await sleep(600);
};
// With many tabs the strip scrolls; the first tab is brought into view (and opened) before it is dragged.
await clickAt('#tabs .tab:nth-child(1) .nm');
const activeBeforeDrag = await active();
await dragTab(0, 2);
const moved = await order();
await sleep(500);
const savedOrder = readData('session').tabs.map((t) => t.path.split(/[\\/]/).pop()).join();
const was = before.split(',');
check(moved === [was[1], was[2], was[0], ...was.slice(3)].join() && (await active()) === activeBeforeDrag && savedOrder === moved, 'dragging a tab moves it, leaves the open tab open, and the session keeps the order', `${before} -> ${moved}; saved ${savedOrder}`);
await dragTab(2, 0);
check((await order()) === before, 'dragging it back puts the order back', await order());

check(await quit(main), 'Visor quits');
finish();
