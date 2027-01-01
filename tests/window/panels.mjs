// The side panel's Files, Quick open, Find, and the cards that links to other files show.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  active, check, clickAt, doc, files, finish, hover, js, key, mouse, open, palette, quit, setTop, shows, sleep, tabs,
  type, waitFor,
} from './harness.mjs';
import { writeSamples } from './samples.mjs';

writeSamples();
const main = await open(...['a', 'b', 'c', 'd', 'e'].map((n) => doc(`${n}.md`)));
// Every file is read once; then three of them change.
for (let i = 1; i <= 5; i++) await clickAt(`#tabs .tab:nth-child(${i}) .nm`);
for (const n of ['b', 'c', 'd']) appendFileSync(doc(`${n}.md`), '\n\nAdded later.\n');
await waitFor(async () => (await tabs()).filter((t) => t.dot).length === 3);

// ---- Files
await clickAt('#tabs .tab:nth-child(1) .nm');
await clickAt('#railseg button[data-pane="files"]');

await waitFor(async () => (await files()).rows.length >= 7);
let pane = await files();
check(pane.pane && pane.head.endsWith('docs') && pane.n === '6', 'Files lists the open file\'s folder, with the count on its tab', `${pane.head}, ${pane.n}`);
check(pane.rows.join() === '/notes,a.md!,b.md*new,c.md*new,d.md*new,e.md,f.md', 'Files: the subfolder, the Markdown files, the open one lit, dots on the files changed since they were read', pane.rows.join());
check(pane.foot === '6 Markdown files | 3 changed', 'Files: the count and the changed count at the foot', pane.foot);
await clickAt('#files .fl-item.dir');
await waitFor(async () => (await files()).head.endsWith('notes'));
pane = await files();
check(pane.rows.join() === 'n1.md', 'a subfolder opens in Files', `${pane.head}: ${pane.rows.join()}`);
await clickAt('#fl-head .up[data-tip^="Back"]');
await waitFor(async () => (await files()).head.endsWith('docs'));
check((await files()).rows.length === 7, 'Back returns to the open file\'s folder');
writeFileSync(doc('g.md'), '# A new file G\n\nWritten just now.\n');
await clickAt('#railseg button[data-pane="outline"]');
await clickAt('#railseg button[data-pane="files"]');
await waitFor(async () => (await files()).rows.includes('g.md'));
check((await files()).rows.includes('g.md'), 'a file written meanwhile shows when Files is shown again');
await clickAt('#files .fl-item[data-path$="f.md"] .nm');
await waitFor(async () => (await active()) === 'f.md');
check((await active()) === 'f.md' && (await tabs()).length === 5, 'a click in Files opens the file in this tab');
check((await files()).rows.includes('f.md!'), 'and Files lights it');
await key('ArrowLeft', { alt: true });
await waitFor(async () => (await active()) === 'a.md');
check((await active()) === 'a.md', 'Alt+Left comes back');
await clickAt('#railseg button[data-pane="outline"]');

// ---- Quick open
await key('p', { ctrl: true });
let quick = await palette();
check(quick.open && quick.focus === 'qo-in', 'Ctrl+P opens Quick open with the cursor in it', JSON.stringify(quick.focus));
await waitFor(async () => (await palette()).rows.length > 3);
quick = await palette();
// Every recent file here sits in this folder, so Recent is folded into it: each file shows once.
check(quick.secs[0] === 'This folder · docs' && quick.rows.some((r) => r.startsWith('n1.md')) && new Set(quick.rows.map((r) => r.replace('!', ''))).size === quick.rows.length, 'with no query: this folder (and below), each file once', `${quick.secs.join(' / ')}: ${quick.rows.join()}`);
const fTitleWord = readFileSync(doc('f.md'), 'utf8').match(/^# +(.+)$/m)[1].split(/\s+/).find((w) => w.length > 6);
await type(fTitleWord.toLowerCase());
await waitFor(async () => (await palette()).rows[0]?.startsWith('f.md'));
quick = await palette();
check(quick.rows[0] === 'f.md!', 'a word of a file\'s title finds it', `${fTitleWord}: ${quick.rows.join()}`);
await key('Enter');
await waitFor(async () => (await active()) === 'f.md');
check(!(await palette()).open && (await active()) === 'f.md' && (await tabs()).length === 5, 'Enter opens it here and closes Quick open');
await key('ArrowLeft', { alt: true });
await waitFor(async () => (await active()) === 'a.md');
const target = await js(`[...document.querySelectorAll('#doc h2')][4].textContent.trim()`);
await setTop(0);
await key('p', { ctrl: true });
await type('#' + target);
quick = await palette();
check(quick.secs.join() === 'Headings in this file' && quick.rows[0] === target + '!', '# searches the open file\'s headings only', `${target}: ${quick.rows.slice(0, 3).join()}`);
await key('Enter');
const headTop = () => js(`(() => { const h = [...document.querySelectorAll('#doc h2')][4]; return Math.round(h.getBoundingClientRect().top - document.getElementById('scroller').getBoundingClientRect().top); })()`);
// A smooth scroll over half the page: wait for it to land.
await waitFor(async () => { const y = await headTop(); return y >= 0 && y <= 40; }, 3000);
const hy = await headTop();
check(hy >= 0 && hy <= 40, 'Enter on a heading scrolls to it', `${hy}px from the top`);
await key('p', { ctrl: true });
await type('c.md');
await key('Enter', { ctrl: true });
await waitFor(async () => (await active()) === 'c.md');
check((await active()) === 'c.md' && (await tabs()).length === 5, 'a file already open in a tab switches to that tab');
await clickAt('#tabs .tab:nth-child(1) .nm');
await key('p', { ctrl: true });
await key('Escape');
check(!(await palette()).open, 'Esc closes Quick open');

// ---- Find
const plain = await js(`document.getElementById('doc').textContent`);
const find = () => js(`(() => ({ open: document.getElementById('app').classList.contains('s-find'), focus: document.activeElement?.id,
  count: document.getElementById('find-count').textContent, marks: document.querySelectorAll('#doc mark.hit').length,
  cur: document.querySelectorAll('#doc mark.hit.cur').length, ticks: document.querySelectorAll('#ruler .tk.hit').length,
  curY: (() => { const m = document.querySelector('#doc mark.hit.cur'); if (!m) return null; const s = document.getElementById('scroller'); return Math.round(m.getBoundingClientRect().top - s.getBoundingClientRect().top); })() }))()`);
await key('f', { ctrl: true });
let found = await find();
check(found.open && found.focus === 'find-in', 'Ctrl+F opens Find with the cursor in it');
await type('Plant');
await waitFor(async () => / of /.test((await find()).count));
found = await find();
const total = Number(found.count.split(' of ')[1]);
// Find starts at the first hit from where you are reading, not at the top.
const first = Number(found.count.split(' of ')[0]);
check(first >= 1 && total > 3 && found.marks >= total && found.cur >= 1 && found.ticks >= 2, 'typing finds every hit: the count, the tint, the current one, ticks on the ruler', `${found.count}, ${found.marks} marks, ${found.ticks} ticks`);
check(found.curY !== null && found.curY > 0 && found.curY < 900, 'the current hit is in view', String(found.curY));
await key('Enter');
const next = (first % total) + 1;
check((await find()).count === `${next} of ${total}`, 'Enter goes to the next hit', `${found.count} -> ${(await find()).count}`);
await key('Enter', { shift: true });
check((await find()).count === `${first} of ${total}`, 'Shift+Enter goes back', (await find()).count);
await clickAt('#find-word');
await sleep(400);
const words = Number((await find()).count.split(' of ')[1] || 0);
await clickAt('#find-case');
await sleep(400);
const cased = (await find()).count;
check(words > 0 && words < total, 'Whole word drops the hits inside longer words (Plants)', `${total} -> ${words}`);
check(cased === 'No results' || Number(cased.split(' of ')[1]) < words, 'Match case drops the hits in another case', cased);
await clickAt('#find-case');
await clickAt('#find-word');
// A live reload keeps Find going: a save that adds hits is searched again.
await js(`(() => { const i = document.getElementById('find-in'); i.value = 'FINDME'; i.dispatchEvent(new Event('input')); })()`);
await sleep(500);
check((await find()).count === 'No results', 'no hits says so', (await find()).count);
appendFileSync(doc('a.md'), '\n\nFINDME-ONE and FINDME-TWO, saved while Find is open.\n');
await waitFor(async () => (await find()).count === '1 of 2');
check((await find()).count === '1 of 2', 'a save while Find is open is searched again', (await find()).count);
await js(`document.getElementById('find-in').select()`);
await type('FINDME-TWO');
await key('Enter');
check((await find()).count === '1 of 1', 'Enter right after typing searches what was typed', (await find()).count);
// Typed and closed at once: the search waiting to run must not mark the page after Find closed.
await type('X');
await key('Escape');
await sleep(400);
found = await find();
check(!found.open && found.marks === 0 && found.ticks === 0, 'Esc closes Find and takes the tints away');
check(await shows('FINDME-ONE and FINDME-TWO, saved while Find is open.') && (await js(`document.getElementById('doc').textContent.length`)) > plain.length, 'the text is whole again');
await clickAt('#rb-read');
// Find on a page with review marks (b) leaves its words and its Copy text as they were.
await clickAt('#tabs .tab:nth-child(2) .nm');
const bBefore = await js(`document.getElementById('doc').innerHTML`);
await key('f', { ctrl: true });
await js(`(() => { const i = document.getElementById('find-in'); i.value = 'the'; i.dispatchEvent(new Event('input')); })()`);
await sleep(600);
const bHits = (await find()).marks;
await key('Escape');
check(bHits > 0 && (await js(`document.getElementById('doc').innerHTML`)) === bBefore, 'on a page with review marks, Find\'s tints come and go without changing the page', `${bHits} marks`);
await clickAt('#tabs .tab:nth-child(1) .nm');

// ---- Link cards
const card = () => js(`(() => { const c = document.getElementById('lcard'); return { on: document.getElementById('app').classList.contains('s-link'),
  title: c.querySelector('.t')?.textContent, secs: [...c.querySelectorAll('.lc-secs button')].map(b => b.dataset.id), missing: c.classList.contains('missing'),
  body: c.querySelector('.lc-body')?.textContent || '' }; })()`);
await setTop(0);
await hover('#doc a[href="f.md"]');
await waitFor(async () => (await card()).on);
let shown = await card();
const fTitle = readFileSync(doc('f.md'), 'utf8').match(/^# +(.+)$/m)[1].trim();
check(shown.on && shown.title === fTitle && shown.body.length > 20, 'resting on a link to another .md shows its card: title and first lines', `${shown.title}: ${shown.body.slice(0, 40)}`);
check(shown.secs.length >= 3 && shown.secs.includes('when-to-water'), 'with its sections', shown.secs.join());
await hover('#doc h1');
await sleep(600);
check(!(await card()).on, 'and goes when the pointer leaves');
await hover('#doc a[href="missing.md"]');
await waitFor(async () => (await card()).on);
shown = await card();
check(shown.on && shown.missing && shown.title === 'No such file', 'a link to a missing file says so', shown.title);
await hover('#doc a[href="f.md"]');
await waitFor(async () => (await card()).title === fTitle);
await sleep(300);
// Straight onto the card (clickAt would scroll it into view, and a scroll closes the card).
const btn = await js(`(() => { const b = document.querySelector('#lcard .lc-secs button[data-id="when-to-water"]').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
await mouse('mouseMoved', btn.x, btn.y);
await sleep(150);
await mouse('mousePressed', btn.x, btn.y, { button: 'left', buttons: 1, clickCount: 1 });
await mouse('mouseReleased', btn.x, btn.y, { button: 'left', buttons: 0, clickCount: 1 });
await waitFor(async () => (await active()) === 'f.md');
await sleep(600);
const sy = await js(`Math.round(document.getElementById('when-to-water').getBoundingClientRect().top - document.getElementById('scroller').getBoundingClientRect().top)`);
check((await active()) === 'f.md' && sy >= 0 && sy <= 40, 'a section on the card opens the file there', `${sy}px`);
await key('ArrowLeft', { alt: true });
await waitFor(async () => (await active()) === 'a.md');

check(await quit(main), 'Visor quits');
finish();
