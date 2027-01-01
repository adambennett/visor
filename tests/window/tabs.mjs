// Tabs, live reload, review marks, back and forward, and what comes back after a restart.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  T, active, check, clickAt, doc, finish, js, key, names, open, quit, relaunch, review, setTop, shows, sleep, tabs,
  top, uia, waitFor,
} from './harness.mjs';
import { writeSamples } from './samples.mjs';

const h1 = () => js(`document.querySelector('#doc h1')?.textContent`);

writeSamples();
const main = await open(doc('a.md'));
check((await active()) === 'a.md', 'a start file opens in a tab');
const title = uia('title', main.pid);
check(title.startsWith('Tab A') && title.endsWith('Visor'), 'the window title follows the open tab', title);
for (const n of ['b', 'c', 'd', 'e']) {
  await relaunch(doc(`${n}.md`));
  await waitFor(async () => (await active()) === `${n}.md`);
}
let list = await tabs();
check(list.map((t) => t.name).join() === 'a.md,b.md,c.md,d.md,e.md' && list[4].on, 'four second launches open four new tabs', list.map((t) => t.name).join());
await relaunch(doc('a.md').toUpperCase());
await waitFor(async () => (await active()) === 'a.md');
check((await tabs()).length === 5 && (await active()) === 'a.md', 'a second launch of an open file switches to its tab (case ignored)');

await key('Tab', { ctrl: true });
check((await active()) === 'b.md', 'Ctrl+Tab goes to the next tab');
await key('Tab', { ctrl: true, shift: true });
check((await active()) === 'a.md', 'Ctrl+Shift+Tab goes back');
await key('Tab', { ctrl: true, shift: true });
check((await active()) === 'e.md', 'Ctrl+Shift+Tab wraps round');

// Places per tab.
await clickAt('#tabs .tab[data-id] .nm'); // a
await setTop(3000);
await clickAt('#tabs .tab:nth-child(2) .nm');
await setTop(1200);
await clickAt('#tabs .tab:nth-child(1) .nm');
const ta = await top();
await clickAt('#tabs .tab:nth-child(2) .nm');
const tb = await top();
check(Math.abs(ta - 3000) < 3 && Math.abs(tb - 1200) < 3, 'each tab keeps its own scroll', `${ta}, ${tb}`);

// Live reload of the open tab (b), keeping the heading at the top edge. Measured from the top of the scrolling page:
// the review bar that comes with the first marks takes the top of the view.
const before = await js(`(() => { const s = document.getElementById('scroller'); const hs = [...document.querySelectorAll('#doc h1,#doc h2,#doc h3')]; const h = hs.filter(h => h.getBoundingClientRect().top - s.getBoundingClientRect().top <= 4).pop(); return { id: h.id, y: Math.round(h.getBoundingClientRect().top - s.getBoundingClientRect().top) }; })()`);
const plan = readFileSync(doc('b.md'), 'utf8');
writeFileSync(doc('b.md'), plan.replace('\n', '\n\nLIVE-EDIT-ONE inserted at the top, three lines.\n\nAnd another paragraph.\n\nAnd a third.\n'));
const ok1 = await waitFor(() => shows('LIVE-EDIT-ONE'));
const after = await js(`(() => { const h = document.getElementById(${JSON.stringify(before.id)}); return Math.round(h.getBoundingClientRect().top - document.getElementById('scroller').getBoundingClientRect().top); })()`);
check(ok1, 'a save to the open tab redraws it');
check(Math.abs(after - before.y) <= 3, 'the redraw keeps the heading at the top edge', `${before.id}: ${before.y} -> ${after}`);
check((await tabs()).filter((t) => t.on).length === 1 && (await active()) === 'b.md', 'still on the same tab');

// Review marks on a live reload: b was first read when it opened, so the three new paragraphs are marked new.

let rv = await review();
check(rv.on && rv.title === 'Changed since you last read it' && rv.chips === '3 new', 'a save shows the review bar with the count', `${rv.title}: ${rv.chips}`);
check(rv.nw === 3 && rv.newText.startsWith('LIVE-EDIT-ONE'), 'the three new paragraphs wear the new mark', rv.newText);
check(rv.ticks === 3 && rv.dots >= 1, 'ticks on the ruler and a dot in the Outline', `${rv.ticks} ticks, ${rv.dots} dots`);
check(/^You read it .+ · saved just now$/.test(rv.sub), 'the bar says when it was read and saved', rv.sub);
// Changed words and a removed paragraph, in one save.
let planNow = readFileSync(doc('b.md'), 'utf8');
const nameAt = planNow.indexOf('The name: each bed');
const nameEnd = planNow.indexOf('\n\n', nameAt);
planNow = (planNow.slice(0, nameAt) + planNow.slice(nameEnd + 2)).replace('in well under a second and shows it', 'in a fraction of a second and shows it');
// And an item out of the middle of a numbered list.
planNow = planNow.replace(/\n7\. \*\*July\*\*[^\n]*/, '');
writeFileSync(doc('b.md'), planNow);
await waitFor(async () => (await review()).gone === 2);
rv = await review();
check(rv.chg === 1 && rv.ins.includes('fraction') && rv.del.includes('well') && !rv.ins.includes('second'), 'a changed paragraph: the new words tinted, the old ones struck', `${rv.chg}: +${rv.ins} -${rv.del}`);
check(rv.gone === 2 && rv.chips === '3 new1 changed2 removed', 'removed blocks leave a divider each, and the count follows', rv.chips);
const listed = await js(`(() => { const ol = document.querySelector('#doc ol li.gone')?.closest('ol'); return ol ? [...ol.children].filter(li => getComputedStyle(li).display === 'list-item').length : -1; })()`);
check(listed === 11, 'the divider in a numbered list takes no number', `${listed} numbered items`);
const copied = await js(`(() => { const pre = document.createElement('pre'); pre.innerHTML = 'ls <ins class="w">-l</ins> <del class="w">-la</del> x'; return pre.textContent; })()`);
check(copied.includes('-la'), 'sanity: textContent would carry struck words (Copy uses the shown text instead)');
await clickAt('#doc .gone .pill');
check(await js(`(() => { const b = document.querySelector('#doc .gone-body'); return !b.hidden && b.textContent.includes('The name: each bed'); })()`), 'the divider opens to show what was removed');
await clickAt('#rb-del');
check(await js(`document.getElementById('app').classList.contains('hide-del') && getComputedStyle(document.querySelector('#doc p del.w')).display === 'none'`), 'Removed words off hides the struck words');
await clickAt('#rb-del');
check(await js(`getComputedStyle(document.querySelector('#doc p del.w')).display !== 'none'`), 'and on shows them again');
// F8 steps through the changes from the top, in order; Shift+F8 goes back.
await setTop(0);
const marks = await js(`[...document.querySelectorAll('#doc [data-mk]')].length`);
const placeOf = (i) => js(`(() => { const s = document.getElementById('scroller'); const m = [...document.querySelectorAll('#doc [data-mk]')][${i}]; return Math.round(m.getBoundingClientRect().top - s.getBoundingClientRect().top); })()`);
await key('F8');
await sleep(700);
const p0 = await placeOf(0);
await key('F8');
await sleep(700);
const p1 = await placeOf(1);
check(marks === 6 && Math.abs(p0 - 60) <= 4 && Math.abs(p1 - 60) <= 4, 'F8 brings each change in turn just under the bar', `${marks} marks, at ${p0} then ${p1}`);
await key('F8', { shift: true });
await sleep(700);
check(Math.abs((await placeOf(0)) - 60) <= 4, 'Shift+F8 goes back to the one before');
// Mark as read: the marks go, and the next save is marked against this version.
await clickAt('#rb-read');
rv = await review();
check(!rv.on && rv.nw + rv.chg + rv.gone + rv.ticks === 0, 'Mark as read clears the marks and the bar');
await key('F5');
await sleep(500);
check(!(await review()).on, 'and a reload shows none: the version read was kept');
appendFileSync(doc('b.md'), '\n\nLIVE-EDIT-FOUR after Mark as read.\n');
await waitFor(async () => (await review()).nw === 1);
rv = await review();
check(rv.on && rv.chips === '1 new' && rv.newText.startsWith('LIVE-EDIT-FOUR'), 'the next save is marked against the version marked as read', rv.chips);

// A save to a background tab: a dot, then the new text when shown.
appendFileSync(doc('c.md'), '\n\nLIVE-EDIT-TWO in the background.\n');
const dotted = await waitFor(async () => (await tabs()).find((t) => t.name === 'c.md')?.dot);
check(dotted, 'a save to a background tab puts a dot on it');
await clickAt('#tabs .tab:nth-child(3) .nm');
check(await shows('LIVE-EDIT-TWO'), 'showing the tab shows the saved text');
check(!(await tabs()).find((t) => t.name === 'c.md').dot, 'and the dot goes');
rv = await review();
check(rv.on && rv.nw === 1 && rv.newText.startsWith('LIVE-EDIT-TWO'), 'a save made in the background is marked when the tab is shown', rv.chips);
// A save to a tab restored but never shown (d) reloads nothing now, and d shows the text when opened.
appendFileSync(doc('d.md'), '\n\nLIVE-EDIT-THREE.\n');
await sleep(800);
await clickAt('#tabs .tab:nth-child(4) .nm');
check(await shows('LIVE-EDIT-THREE'), 'a tab shown after its save has the new text');
check((await tabs()).find((t) => t.name === 'c.md').dot, 'a tab left with unread changes keeps a dot');

// Back and forward belong to a tab.
await clickAt('#tabs .tab:nth-child(1) .nm');
await setTop(0);
await clickAt('#doc a[href="f.md"]');
check((await h1()) !== 'Tab A' && (await active()) === 'f.md', 'a link opens the other file in the same tab', await h1());
await clickAt('#tabs .tab:nth-child(2) .nm');
await key('ArrowLeft', { alt: true });
check((await active()) === 'b.md', 'Alt+Left in another tab does nothing there');
await clickAt('#tabs .tab:nth-child(1) .nm');
check((await active()) === 'f.md', 'the first tab still shows the followed link');
await key('ArrowLeft', { alt: true });
await waitFor(async () => (await active()) === 'a.md');
check((await active()) === 'a.md' && (await h1()) === 'Tab A', 'Alt+Left goes back in that tab');

// Ctrl+click opens a new tab behind this one, next to it; a middle click on a tab closes it.
await clickAt('#doc a[href="f.md"]', 'left', { ctrl: true });
await waitFor(async () => (await tabs()).length === 6);
list = await tabs();
check(list.length === 6 && list[1].name === 'f.md' && list[0].on, 'Ctrl+click on a .md link opens a new tab beside, behind the open one', list.map((t) => t.name + (t.on ? '*' : '')).join());
await clickAt('#tabs .tab:nth-child(2) .nm', 'middle');
list = await tabs();
check(list.length === 5 && !list.some((t) => t.name === 'f.md'), 'a middle click closes a tab');
await clickAt('#tabs .tab:nth-child(5) .nm');
await key('w', { ctrl: true });
list = await tabs();
check(list.length === 4 && list[3].on && list[3].name === 'd.md', 'Ctrl+W closes the open tab and opens its neighbor', list.map((t) => t.name + (t.on ? '*' : '')).join());
await key('t', { ctrl: true, shift: true });
check((await tabs()).length === 5 && (await active()) === 'e.md', 'Ctrl+Shift+T reopens it');

// ---- A restart: the same tabs, places, and marks
await clickAt('#tabs .tab:nth-child(1) .nm');
await setTop(2500);
await clickAt('#tabs .tab:nth-child(2) .nm');
await setTop(1700);
await sleep(1500);
const saved = { tabs: (await names()).join(), active: await active(), top: await top() };
check(await quit(main), 'the Close button quits Visor');
// Something else changes e while Visor is closed.
writeFileSync(doc('e.md'), readFileSync(doc('e.md'), 'utf8').replace('\n## ', '\n\nEDIT-WHILE-CLOSED.\n\n## '));
const again = await open();
await waitFor(async () => (await tabs())?.length === 5);
await sleep(400);
const back = { tabs: (await tabs()).map((t) => t.name).join(), active: await active(), top: await top() };
check(back.tabs === saved.tabs && back.active === saved.active, 'after a restart the same tabs come back with the same one open', `${back.tabs} ${back.active}`);
check(Math.abs(back.top - saved.top) < 3, 'the open tab is back at its place', `${saved.top} -> ${back.top}`);
rv = await review();
check(back.active === 'b.md' && rv.on && rv.newText.startsWith('LIVE-EDIT-FOUR'), 'after a restart the open tab still shows what changed since it was read', rv.chips);
await waitFor(async () => (await tabs()).find((t) => t.name === 'e.md')?.dot);
const dots = (await tabs()).map((t) => `${t.name}${t.dot ? '*' : ''}`).join();
check(dots === 'a.md,b.md,c.md*,d.md*,e.md*', 'tabs not read yet wear a dot when their file changed since it was read', dots);
await clickAt('#tabs .tab:nth-child(5) .nm');
rv = await review();
check(rv.on && rv.nw === 1 && rv.newText.startsWith('EDIT-WHILE-CLOSED'), 'reopening a file edited while Visor was closed marks the edit', rv.newText);
check(existsSync(join(T, 'data', 'seen')) && readdirSync(join(T, 'data', 'seen')).length >= 5, 'the last-read copies live in the run\'s own data folder', join(T, 'data', 'seen'));
await clickAt('#tabs .tab:nth-child(1) .nm');
await sleep(300);
const ta2 = await top();
check(Math.abs(ta2 - 2500) < 3, 'another tab is back at its place too', String(ta2));
check(uia('title', again.pid).startsWith('Tab A'), 'the window title after a restart');

check(await quit(again), 'and it quits');
finish();
