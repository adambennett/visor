// Editing in the page: each change is checked on disk, byte for byte against what it should be.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  active, appHas, check, clickAt, doc, editing, el, finish, js, key, open, pick, place, quit, relaunch, shows, sleep,
  tabs, type, waitFor,
} from './harness.mjs';

const fence = '```';
const sample = [
  '---', 'title: Edit sample', 'tags: one', '---', '',
  '# Edit sample', '',
  'The first paragraph has *italic words*, __strong words__, and `code`.', 'It wraps onto a second line in the file.', '',
  'Second paragraph stays exactly as it is.', '',
  '## A heading to edit', '',
  '- First item', '- Second item', '  - Nested item', '- Third item', '',
  '* [ ] Task one', '* [x] Task two', '',
  '| Name | Value |', '|------|-------|', '| alpha | one |', '| beta | two |', '',
  `${fence}js`, 'const a = 1;', fence, '',
  '> Quoted text here.', '',
  'Join one.', '', 'Join two.', '',
  'Last paragraph.', '',
].join('\n');
writeFileSync(doc('ed.md'), sample);
const crlf = ['# CRLF sample', '', 'One line here.', '', 'Another line, untouched.', ''].join('\r\n');
writeFileSync(doc('crlf.md'), crlf);
const main = await open(doc('ed.md'));
const disk = (n = 'ed.md') => readFileSync(doc(n), 'utf8');
const onDisk = (want, n = 'ed.md', ms = 5000) => waitFor(async () => disk(n) === want, ms);
// The caret at the end of an element's text (or right after `text` in it), or `text` selected.

// The look: a paragraph, a heading, and code keep every style and place in edit mode.
const STYLE = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'color', 'whiteSpace', 'overflowWrap', 'wordBreak', 'textIndent', 'marginTop', 'marginBottom', 'paddingLeft'];
const look = () => js(`(() => {
  const pick = (el) => { const cs = getComputedStyle(el); const o = {}; for (const k of ${JSON.stringify(STYLE)}) o[k] = cs[k]; o.box = [el.offsetTop, el.offsetLeft, el.offsetWidth, el.offsetHeight].join(); return o; };
  const p = [...document.querySelectorAll('#doc p')].find((e) => e.textContent.startsWith('The first paragraph'));
  const h = document.querySelector('#doc h2');
  const code = document.querySelector('#doc pre code');
  return { p: pick(p), h: pick(h), code: pick(code), pre: pick(code.parentElement), docH: document.getElementById('doc').offsetHeight };
})()`);
const read1 = await look();
check(await js(`document.getElementById('b-edit').dataset.tip`) === 'Edit this file here (Ctrl+E)', 'the Edit button edits here');
await key('e', { ctrl: true });
await waitFor(editing, 6000);
const edit1 = await look();
const chrome = await js(`({ btn: document.getElementById('b-edit-t').textContent, on: document.getElementById('b-edit').classList.contains('on'), st: document.getElementById('st-edit').hidden ? '' : document.getElementById('st-edit').textContent, focus: document.activeElement.id, ce: document.getElementById('doc').getAttribute('contenteditable') })`);
check(chrome.btn === 'Done' && chrome.on && chrome.st === 'Editing' && chrome.focus === 'doc' && chrome.ce === 'true', 'Ctrl+E: Edit reads Done, the status bar says Editing, and the caret is in the page', JSON.stringify(chrome));
const diffs = [];
for (const part of ['p', 'h', 'code', 'pre']) for (const k of Object.keys(read1[part])) if (read1[part][k] !== edit1[part][k]) diffs.push(`${part}.${k}: ${read1[part][k]} -> ${edit1[part][k]}`);
if (read1.docH !== edit1.docH) diffs.push(`page height ${read1.docH} -> ${edit1.docH}`);
check(!diffs.length, 'a paragraph, a heading, and code look exactly the same in edit mode (styles and places)', diffs.join('; '));

// A paragraph: a word made bold, and text added. Only its lines change on disk (bold as the file spells it: __).
let want = sample;
await place('#doc p', 'first', 'select');
await key('b', { ctrl: true });
await place('#doc p', 'in the file.', 'after');
await type(' Added text.');
await key('s', { ctrl: true });
want = want.replace('The first paragraph', 'The __first__ paragraph').replace('in the file.', 'in the file. Added text.');
check(await onDisk(want), 'a paragraph edited and a word bolded: on disk only its lines changed (Ctrl+S)', JSON.stringify(disk().split('\n').filter((l, i) => l !== want.split('\n')[i]).slice(0, 3)));
check(await editing(), 'and editing goes on after the save');

// A heading, a list item, a new item (Enter), a table cell, and a code block.
await place('#doc h2', 'A heading to edit', 'end');
await type(' now');
await place('#doc li', 'Second item', 'after');
await type(' changed');
await place('#doc li', 'Third item', 'end');
await key('Enter');
await type('Fourth item');
await place('#doc td', 'two', 'end');
await type(' plus');
await place('#doc pre', 'const', 'end');
await key('Enter');
await type('const b = 2;');
await key('s', { ctrl: true });
want = want.replace('## A heading to edit', '## A heading to edit now').replace('- Second item', '- Second item changed')
  .replace('- Third item', '- Third item\n- Fourth item').replace('| beta | two |', '| beta | two plus |').replace('const a = 1;', 'const a = 1;\nconst b = 2;');
const got = disk();
check(got === want, 'a heading, a list item, a new item, a table cell, and a code block, each written back in place', JSON.stringify(got.split('\n').map((l, i) => [l, want.split('\n')[i]]).filter(([a, b]) => a !== b).slice(0, 4)));
// A task's box.
await clickAt('#doc li.task .box');
want = want.replace('* [ ] Task one', '* [x] Task one');
check(await onDisk(want, 'ed.md', 4000), 'a click on a task box ticks it on disk (saved after a pause)');
// Native undo: typed text undone leaves nothing to write.
const mtime = statSync(doc('ed.md')).mtimeMs;
await place('#doc p', 'Second paragraph stays', 'end');
await type(' undo-me');
await key('z', { ctrl: true });
await sleep(300);
const undone = await js(`[...document.querySelectorAll('#doc p')].some((p) => p.textContent.includes('undo-me'))`);
await key('s', { ctrl: true });
await sleep(800);
check(!undone && disk() === want && statSync(doc('ed.md')).mtimeMs === mtime, 'Ctrl+Z undoes typing, and a save with nothing changed writes nothing', `undone ${!undone}`);
// Backspace at the start of a paragraph joins it to the one before.
await place('#doc p', 'Join two.', 'before');
await key('Backspace');
await key('s', { ctrl: true });
want = want.replace('Join one.\n\nJoin two.', 'Join one.Join two.');
check(await onDisk(want), 'Backspace at the start of a paragraph joins it to the one before', JSON.stringify(disk().match(/Join[^\n]*\n*[^\n]*/)?.[0]));
// Esc: saved, editing over, no review marks, no Live pulse, no tab dot; F5 shows none either.
await place('#doc p', 'Last paragraph.', 'after');
await type(' Esc saves.');
await key('Escape');
want = want.replace('Last paragraph.', 'Last paragraph. Esc saves.');
const saved = await onDisk(want);
await waitFor(async () => !(await editing()));
const after = await js(`({ bar: document.getElementById('app').classList.contains('s-conflict') ? document.getElementById('eb-title').textContent + ': ' + document.getElementById('eb-sub').textContent : '', st: document.getElementById('st-edit').textContent, editing: document.getElementById('app').classList.contains('s-editing'), review: document.getElementById('app').classList.contains('s-review'), pulse: document.getElementById('live').classList.contains('pulse'), btn: document.getElementById('b-edit-t').textContent, ce: document.getElementById('doc').hasAttribute('contenteditable'), code: document.querySelectorAll('#doc pre code span').length, text: document.getElementById('doc').textContent.includes('Esc saves.') })`);
const dot = (await tabs()).some((t) => t.dot);
check(saved && !after.editing && !after.review && !after.pulse && !dot && after.btn === 'Edit' && !after.ce && after.text, 'Esc saves and leaves edit mode: no review marks, no Live pulse, no tab dot', JSON.stringify(after));
check(after.code > 0, 'the code block is colored again after leaving', String(after.code));
await key('F5');
await sleep(600);
check(!(await appHas('s-review')), 'and F5 shows no marks: Visor\'s own saves are what you last read');
await sleep(1500);
check(!(await js(`document.getElementById('live').classList.contains('pulse')`)), 'the watcher never reported Visor\'s own saves (no Live pulse)');

// An outside save while nothing is unsaved: editing moves to the new version.
await key('e', { ctrl: true });
await waitFor(editing);
writeFileSync(doc('ed.md'), disk().replace('Second paragraph stays exactly as it is.', 'Second paragraph stays exactly as it is. OUTSIDE-ONE'));
want = disk();
const moved = await waitFor(() => js(`document.getElementById('doc').textContent.includes('OUTSIDE-ONE') && document.getElementById('app').classList.contains('s-editing') && !document.getElementById('app').classList.contains('s-conflict')`), 5000);
check(moved, 'an outside save with no edits pending: the page shows it and editing goes on');
// An outside save under unsaved edits: the bar, and the file is not overwritten. Keep mine writes yours.
await place('#doc p', 'Last paragraph.', 'before');
await type('MINE ');
const theirs = disk().replace('Join one.Join two.', 'Join one.Join two. OUTSIDE-TWO');
writeFileSync(doc('ed.md'), theirs);
const bar = await waitFor(() => appHas('s-conflict'), 5000);
await sleep(2200);
check(bar && disk() === theirs && (await js(`document.getElementById('eb-mine').hidden === false && document.getElementById('eb-theirs').hidden === false`)), 'the file changed on disk mid-edit: the bar shows Keep mine and Take theirs, and the file is not overwritten', `bar ${bar}`);
await clickAt('#eb-mine');
want = want.replace('Last paragraph.', 'MINE Last paragraph.');
check(await onDisk(want) && !(await appHas('s-conflict')) && (await editing()), 'Keep mine writes your version over theirs, and editing goes on', JSON.stringify(disk().slice(-80)));
// Take theirs: your unsaved edits go, and the page shows the file as it is.
await place('#doc p', 'Second paragraph', 'before');
await type('DROPPED ');
const theirs2 = disk().replace('Join one.Join two.', 'Join one.Join two. OUTSIDE-THREE');
writeFileSync(doc('ed.md'), theirs2);
await waitFor(() => appHas('s-conflict'), 5000);
await clickAt('#eb-theirs');
await sleep(800);
const tt = await js(`({ editing: document.getElementById('app').classList.contains('s-editing'), text: document.getElementById('doc').textContent })`);
check(disk() === theirs2 && !tt.editing && tt.text.includes('OUTSIDE-THREE') && !tt.text.includes('DROPPED'), 'Take theirs drops your edits and shows the file as it is on disk', JSON.stringify({ editing: tt.editing }));

// Autosave, then closing the tab with an edit not saved yet.
await key('e', { ctrl: true });
await waitFor(editing);
await place('#doc p', 'Second paragraph', 'before');
await type('AUTO ');
const autoWant = disk().replace('Second paragraph', 'AUTO Second paragraph');
check(await onDisk(autoWant, 'ed.md', 4000), 'typing is saved by itself after a pause');
// Ctrl+1 (this same tab) while editing: the page is not drawn over, and nothing is lost.
await place('#doc p', 'AUTO ', 'after');
await type('KEPT ');
await key('1', { ctrl: true });
await sleep(400);
const kept = await shows('AUTO KEPT Second');
await key('s', { ctrl: true });
const keptWant = autoWant.replace('AUTO Second', 'AUTO KEPT Second');
check(kept && (await editing()) && (await onDisk(keptWant)), 'Ctrl+1 on the tab being edited keeps the page and its edit');
// A CRLF file in a second tab: Ctrl+E there, an edit, and every line ending stays CRLF.
await relaunch(doc('crlf.md'));
await waitFor(async () => (await active()) === 'crlf.md', 6000);
check(!(await editing()) && disk() === keptWant, 'switching tabs leaves edit mode (saved)');
await key('e', { ctrl: true });
await waitFor(editing);
await place('#doc p', 'One line here.', 'after');
await type(' More.');
await key('w', { ctrl: true });
const crlfWant = crlf.replace('One line here.', 'One line here. More.');
check(await onDisk(crlfWant, 'crlf.md'), 'a CRLF file keeps CRLF on every line, and closing the tab saves first', JSON.stringify(disk('crlf.md')));
// Closing the window with an edit not saved yet: it is saved first.
await waitFor(async () => (await active()) === 'ed.md', 4000);
await key('e', { ctrl: true });
await waitFor(editing);
await place('#doc p', 'Esc saves.', 'after');
await type(' Closed.');
const closeWant = disk().replace('Esc saves.', 'Esc saves. Closed.');
check((await quit(main)) && disk() === closeWant, 'closing the window saves the edit first, then quits', JSON.stringify(disk().slice(-60)));
finish();
