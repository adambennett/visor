// Unread marks while editing, the toolbar saying what the next letter will be, and pinned tabs.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  active, cdp, check, clickAt, doc, editing, finish, js, key, menuIds, open, pick, place, quiet, quit, rclick,
  readData, sleep, tabEl, tabs, type, waitFor,
} from './harness.mjs';

const read = ['# Plan', '', 'Alpha was read.', '', 'Beta was read.', '', 'Gamma was read.', '', 'Delta was read.', ''].join('\n');
writeFileSync(doc('plan.md'), read);
for (const n of ['p1', 'p2', 'p3']) writeFileSync(doc(`${n}.md`), `# ${n}\n\nA tab to pin.\n`);
const main = await open(doc('p1.md'), doc('p2.md'), doc('p3.md'), doc('plan.md'));
await sleep(500);
const disk = () => readFileSync(doc('plan.md'), 'utf8');
const para = (text) => `[...document.querySelectorAll('#doc p')].find((e) => e.textContent.includes(${JSON.stringify(text)}))`;
const marks = () => js(`(() => {
  const ps = [...document.querySelectorAll('#doc p')].map((p) => ({ t: p.textContent.trim(), mk: p.dataset.mk || '', gone: p.classList.contains('mk-gone-at') }));
  return { ps, ins: document.querySelectorAll('#doc ins.w').length, del: document.querySelectorAll('#doc del.w').length, gone: document.querySelectorAll('#doc .gone').length,
    review: document.getElementById('app').classList.contains('s-review'), title: document.getElementById('rb-title').textContent,
    chips: document.getElementById('rb-chips').textContent };
})()`);
const mkOf = (m, start) => m.ps.find((p) => p.t.startsWith(start))?.mk ?? 'none';
const caretEnd = (text) => place('#doc p', text, 'end');

// Something else changes the file while it is open: Beta changed, a new paragraph, Gamma taken out.
const changed = ['# Plan', '', 'Alpha was read.', '', 'Beta was changed meanwhile.', '', 'A new paragraph arrived.', '', 'Delta was read.', ''].join('\n');
writeFileSync(doc('plan.md'), changed);
check(await waitFor(async () => (await marks()).gone === 1, 6000), 'changes made elsewhere are marked on a live reload');
let m = await marks();
check(mkOf(m, 'Beta') === 'chg' && mkOf(m, 'A new') === 'new' && m.ins > 0, 'reading: a changed and a new paragraph, words tinted, a removed divider', JSON.stringify(m));

// Edit keeps them, as bars only.
await key('e', { ctrl: true });
check(await waitFor(editing, 6000), 'Ctrl+E starts editing');
m = await marks();
const gonePara = m.ps.find((p) => p.gone);
check(m.review && mkOf(m, 'Beta') === 'chg' && mkOf(m, 'A new') === 'new' && m.ins === 0 && m.del === 0 && m.gone === 0 && gonePara?.t.startsWith('A new'),
  'editing: the unread changes stay marked as bars, with no tints or divider; a red dot where Gamma went', JSON.stringify(m));
check(m.title === 'Unread changes stay marked while you edit', 'editing: the review bar says the marks stay', m.title);
const under = await js(`({ bar: document.querySelector('.review-bar').getBoundingClientRect().bottom, etb: document.getElementById('etb').getBoundingClientRect().top })`);
check(under.etb >= under.bar, 'editing: the toolbar floats under the review bar', JSON.stringify(under));

// Enter at the end of the marked Beta, then your own paragraph: the copy the editor made wears no mark; Beta keeps its.
await caretEnd('Beta was changed');
await key('Enter');
await type('My own note.');
await sleep(300);
m = await marks();
check(mkOf(m, 'My own note') === '' && mkOf(m, 'Beta') === 'chg', 'your own new paragraph carries no mark, and Beta keeps its', JSON.stringify(m.ps));
await key('s', { ctrl: true });
check(await waitFor(async () => disk().includes('My own note.'), 5000), 'the save wrote your paragraph');
await key('Escape');
check(await waitFor(async () => !(await editing()), 5000), 'Esc stops editing');
await sleep(400);
m = await marks();
check(mkOf(m, 'Beta') === 'chg' && mkOf(m, 'A new') === 'new' && mkOf(m, 'My own note') === '' && m.gone === 1 && m.ins > 0 && /1 new.*1 changed.*1 removed/.test(m.chips),
  'after Done: the unread changes are still marked in full, your paragraph is not', JSON.stringify(m));

// Typing in a marked paragraph takes its mark away at once, and it stays away after Done.
await key('e', { ctrl: true });
await waitFor(editing, 6000);
await caretEnd('Beta was changed');
await type(' Seen.');
await sleep(300);
m = await marks();
check(mkOf(m, 'Beta') === '' && mkOf(m, 'A new') === 'new', 'typing in a marked paragraph drops its bar at once; the other stays', JSON.stringify(m.ps));

// The toolbar lights at once: Bold pressed with nothing selected, then pressed again; Ctrl+I; then a letter typed.
const lit = (id) => js(`document.querySelector('#etb [data-tb="${id}"]').classList.contains('on')`);
await caretEnd('Alpha was read');
await sleep(200);
const before = await lit('bold');
await clickAt('#etb [data-tb="bold"]');
const boldOn = await lit('bold');
await clickAt('#etb [data-tb="bold"]');
const boldOff = await lit('bold');
check(!before && boldOn && !boldOff, 'Bold lights the moment it is pressed with nothing selected, and goes out when pressed again', JSON.stringify({ before, boldOn, boldOff }));
await key('i', { ctrl: true });
const italOn = await lit('italic');
await type('x');
const italTyped = await js(`(() => { const p = ${para('Alpha was read')}; return { on: document.querySelector('#etb [data-tb="italic"]').classList.contains('on'), em: !!p.querySelector('em, i') }; })()`);
check(italOn && italTyped.on && italTyped.em, 'Ctrl+I lights Italic at once, and it stays lit on the letter typed in italics', JSON.stringify({ italOn, italTyped }));
await key('i', { ctrl: true });
check(!(await lit('italic')), 'Ctrl+I again puts Italic out at once');
await js(`(() => { const h = document.querySelector('#doc h1'); const r = document.createRange(); r.selectNodeContents(h); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
await sleep(300);
check(!(await lit('bold')), "a heading's own weight does not light Bold");

// The toolbar says what the next letter will be, through backspaces. Letters are real key presses here, as a person
// types them.
const typeKeys = async (text) => {
  for (const ch of text) {
    const code = ch.toUpperCase().charCodeAt(0);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: `Key${ch.toUpperCase()}`, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: `Key${ch.toUpperCase()}`, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    await sleep(120);
  }
  await sleep(300);
};
const backs = async (n) => { for (let i = 0; i < n; i++) await key('Backspace'); };
// The letter before the caret, and whether it is in italics.
const lastLetter = () => js(`(() => { const s = getSelection(); const n = s.anchorNode; const t = n?.nodeType === 3 ? n : null; const el = t ? t.parentElement : n; return { ch: t ? t.nodeValue.slice(0, s.anchorOffset).slice(-1) : '', em: !!el?.closest('em, i') }; })()`);
const steps = [];
await caretEnd('Delta was read');
await sleep(200);
steps.push(['1 caret', await lit('italic')]);
await clickAt('#etb [data-tb="italic"]');
steps.push(['2 pressed', await lit('italic')]);
await typeKeys('asd');
steps.push(['3 typed', await lit('italic'), (await lastLetter()).em]);
await backs(3);
steps.push(['4 erased', await lit('italic')]);
await typeKeys('as');
steps.push(['5 typed', await lit('italic'), (await lastLetter()).em]);
await backs(2);
steps.push(['6 erased', await lit('italic')]);
await clickAt('#etb [data-tb="italic"]');
steps.push(['7 pressed', await lit('italic')]);
await typeKeys('a');
steps.push(['8 typed', await lit('italic'), (await lastLetter()).em]);
const want = [['1 caret', false], ['2 pressed', true], ['3 typed', true, true], ['4 erased', true], ['5 typed', true, true], ['6 erased', true], ['7 pressed', false], ['8 typed', false, false]];
check(JSON.stringify(steps) === JSON.stringify(want), 'Italic through typing and backspacing: lit exactly when the next letter will be in italics', JSON.stringify(steps));
await backs(1);
// At the end of italic words, Italic pressed goes out, and the letter typed is plain.
const mid = [];
await js(`(() => { const p = ${para('Alpha was read')}; const t = p.querySelector('em, i')?.firstChild; if (!t) return; const r = document.createRange(); r.setStart(t, t.nodeValue.length); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
await sleep(300);
mid.push(await lit('italic'));
await key('i', { ctrl: true });
mid.push(await lit('italic'));
await typeKeys('q');
const q = await lastLetter();
mid.push(await lit('italic'), q.ch === 'q' && !q.em);
check(JSON.stringify(mid) === '[true,false,false,true]', 'at the end of italic words: lit, Ctrl+I puts it out, and the letter typed is plain and stays out', JSON.stringify(mid));
await backs(1);
// Bold and Italic together, then Bold alone taken back off before typing.
await caretEnd('Delta was read');
await sleep(200);
await clickAt('#etb [data-tb="bold"]');
await clickAt('#etb [data-tb="italic"]');
const both = [await lit('bold'), await lit('italic')];
await clickAt('#etb [data-tb="bold"]');
both.push(await lit('bold'), await lit('italic'));
await typeKeys('z');
const z = await js(`(() => { const s = getSelection(); const el = s.anchorNode.nodeType === 3 ? s.anchorNode.parentElement : s.anchorNode; return { b: !!el.closest('strong, b'), i: !!el.closest('em, i') }; })()`);
both.push(await lit('bold'), await lit('italic'), z.b, z.i);
check(JSON.stringify(both) === '[true,true,false,true,false,true,false,true]', 'Bold and Italic pressed together, Bold taken back: the letter is italic only, and the toolbar agrees', JSON.stringify(both));
await backs(1);
// Moving the caret away forgets what was pressed: the toolbar reads the page again.
await clickAt('#etb [data-tb="italic"]');
await caretEnd('Alpha was read');
await sleep(300);
await caretEnd('Delta was read');
await sleep(300);
check(!(await lit('italic')), 'a press is forgotten once the caret moves away and back');
quiet(main, 'after typing, toolbar presses, and backspaces');
await key('Escape');
await waitFor(async () => !(await editing()), 5000);
await sleep(400);
m = await marks();
check(mkOf(m, 'Beta') === '' && mkOf(m, 'A new') === 'new' && m.gone === 1, 'after Done: the paragraph you typed in stays unmarked, the rest stay marked', JSON.stringify(m));

// Mark as read while editing: the bars and the bar go, and reading again shows none.
await key('e', { ctrl: true });
await waitFor(editing, 6000);
await clickAt('#rb-read');
m = await marks();
check(!m.review && m.ps.every((p) => !p.mk), 'Mark as read while editing takes every mark off', JSON.stringify(m));
await key('Escape');
await waitFor(async () => !(await editing()), 5000);
await sleep(400);
m = await marks();
check(!m.review && m.ps.every((p) => !p.mk) && m.gone === 0, 'and none come back after Done');

// ---- Pinned tabs
const strip = () => js(`[...document.querySelectorAll('#tabs .tab')].map((t) => t.querySelector('.nm').textContent + (t.classList.contains('pinned') ? '*' : '') + (t.querySelector('.x') ? '' : '-x') + (t.querySelector('.ttack') ? '+tack' : ''))`);
const session = () => readData('session');

await rclick(tabEl('p3.md'));
const ids = await menuIds();
check(ids[0] === 'pin' && !ids.includes('unpin'), "a tab's right-click menu starts with Pin tab", JSON.stringify(ids));
const tackColor = await js(`getComputedStyle(document.querySelector('#ctx-menu .vm-item[data-id="pin"] svg')).getPropertyValue('--pin-face').trim()`);
check(tackColor === 'currentColor', 'Pin tab wears the thumbtack in the menu\'s own color', tackColor);
await pick('pin');
let st = await strip();
check(st[0] === 'p3.md*-x+tack' && st.slice(1).every((t) => !t.includes('*')), 'Pin tab moves it to the front, with the thumbtack in place of the close button', JSON.stringify(st));
const face = await js(`getComputedStyle(${tabEl('p3.md')}.querySelector('.ttack svg')).getPropertyValue('--pin-face').trim()`);
check(face === '#e8505b', 'a pinned tab wears the red tack', face);
const tip = await js(`${tabEl('p3.md')}.querySelector('.ttack').dataset.tip`);
check(tip === 'Pinned. Click to unpin', "the tack's tip says how to unpin", tip);
check(await waitFor(async () => session()?.tabs?.[0]?.pinned === true && session().tabs.filter((t) => t.pinned).length === 1, 3000), 'the pin is kept in session.json', JSON.stringify(session()));
await rclick(tabEl('p3.md'));
check((await menuIds())[0] === 'unpin', 'a pinned tab offers Unpin tab');
await key('Escape');

// Close other tabs (from p1) leaves the pinned tab open.
await rclick(tabEl('p1.md'));
await pick('others');
await sleep(500);
st = await strip();
check(JSON.stringify(st) === JSON.stringify(['p3.md*-x+tack', 'p1.md']), 'Close other tabs leaves the pinned tab open', JSON.stringify(st));
// Close all tabs too.
await rclick(tabEl('p1.md'));
await pick('all');
await sleep(500);
st = await strip();
check(JSON.stringify(st) === JSON.stringify(['p3.md*-x+tack']) && (await active()) === 'p3.md', 'Close all tabs leaves the pinned tab, and shows it', JSON.stringify(st));
// Clicking the tack unpins.
await clickAt(`#tabs .tab .ttack`);
st = await strip();
check(JSON.stringify(st) === JSON.stringify(['p3.md']), 'clicking the tack unpins the tab, and its close button is back', JSON.stringify(st));
check(await waitFor(async () => (session()?.tabs ?? []).every((t) => !t.pinned), 3000), 'session.json drops the pin');

check(await quit(main), 'Visor quits');
finish();
