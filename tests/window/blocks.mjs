// The toolbar, block changes and inserts, tables, the right-click menus, and Rename. Each change is checked on disk,
// byte for byte.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  active, check, clickAt, copied, doc, editing, el, finish, js, key, menuIds, names, open, pick, place, quit, rclick,
  relaunch, sleep, tabEl, toastText, type, uia, waitFor,
} from './harness.mjs';

const fence = '```';
const sample = ['# Blocks', '', 'Para one.', '', 'Para two.', '', 'Para three.', '', 'Para four.', '', '| H1 | H2 |', '| --- | --- |', '| a | b |', '', 'Last para.', ''].join('\n');
writeFileSync(doc('blk.md'), sample);
for (const [n, h] of [['t1', 'Tab one'], ['t2', 'Tab two'], ['t3', 'Tab three']]) writeFileSync(doc(`${n}.md`), `# ${h}\n\nSome text in ${n}.\n`);
const main = await open(doc('blk.md'));
const disk = (n = 'blk.md') => readFileSync(doc(n), 'utf8');
const onDisk = (want, n = 'blk.md', ms = 5000) => waitFor(async () => disk(n) === want, ms);
const diff = (want, n = 'blk.md') => JSON.stringify(disk(n).split('\n').map((l, i) => [l, want.split('\n')[i]]).filter(([a, b]) => a !== b).slice(0, 4));

// The toolbar: hidden while reading; while editing it floats, and nothing on the page moves or changes.
const BOX = `(() => { const s = document.getElementById('scroller'); const at = (e) => { const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return [Math.round(b.top - s.getBoundingClientRect().top + s.scrollTop), Math.round(b.left), Math.round(b.width), Math.round(b.height), cs.fontSize, cs.lineHeight, cs.marginTop].join(); };
  return { p: at(${el('#doc p', 'Para one.')}), h: at(document.querySelector('#doc h1')), bar: getComputedStyle(document.getElementById('etb')).display }; })()`;
const read = await js(BOX);
await key('e', { ctrl: true });
const started = await waitFor(editing, 6000);
check(started, 'Ctrl+E starts editing');
const withBar = await js(BOX);
await js(`document.getElementById('etb').style.display = 'none'`);
const without = await js(BOX);
await js(`document.getElementById('etb').style.display = ''`);
check(read.bar === 'none' && withBar.bar === 'flex', 'the toolbar shows only in edit mode', `${read.bar} -> ${withBar.bar}`);
check(withBar.p === without.p && withBar.h === without.h && read.p === withBar.p && read.h === withBar.h, 'the toolbar shifts nothing: a paragraph and a heading sit the same with it, without it, and in read mode', JSON.stringify({ read, withBar, without }));

// A table: Enter adds a row (same column), Tab and Shift+Tab move, Tab in the last cell adds a row, Shift+Enter is
// <br>.
let want = sample;
await place('#doc td', 'a', 'after');
await key('Enter');
await type('c');
await key('Tab');
await type('d');
await key('Tab');
await type('e');
await key('Tab', { shift: true });
await type('!');
await place('#doc td', 'b', 'after');
await key('Enter', { shift: true });
await type('b2');
await key('s', { ctrl: true });
want = want.replace('| a | b |', '| a | b<br>b2 |\n| c | d! |\n| e |  |');
check(await onDisk(want), 'a table: Enter adds a row below in the same column, Tab and Shift+Tab move, Tab at the end adds a row, Shift+Enter writes <br>', diff(want));

// Block changes from the keys, each written at once.
const step = async (what, keys, from, to) => {
  for (const [k, m] of keys) await key(k, m);
  want = want.replace(from, to);
  check(await onDisk(want), what, diff(want));
};
await place('#doc p', 'Para one.', 'after');
await step('Ctrl+Alt+2 makes a paragraph a heading 2', [['2', { ctrl: true, alt: true }]], '\nPara one.\n', '\n## Para one.\n');
await step('Ctrl+Alt+0 makes it a paragraph again', [['0', { ctrl: true, alt: true }]], '\n## Para one.\n', '\nPara one.\n');
await place('#doc p', 'Para two.', 'after');
await step('Ctrl+Shift+8 makes a paragraph a bulleted list', [['8', { ctrl: true, shift: true }]], '\nPara two.\n', '\n- Para two.\n');
await step('Ctrl+Shift+7 makes the list a numbered one', [['7', { ctrl: true, shift: true }]], '\n- Para two.\n', '\n1. Para two.\n');
await step('Ctrl+Shift+9 makes it a task list', [['9', { ctrl: true, shift: true }]], '\n1. Para two.\n', '\n- [ ] Para two.\n');
await step('Ctrl+Shift+9 again makes the item a paragraph', [['9', { ctrl: true, shift: true }]], '\n- [ ] Para two.\n', '\nPara two.\n');
await place('#doc p', 'Para three.', 'after');
await step('Ctrl+Shift+. puts a paragraph in a quote', [['.', { ctrl: true, shift: true }]], '\nPara three.\n', '\n> Para three.\n');
await step('and again takes it out', [['.', { ctrl: true, shift: true }]], '\n> Para three.\n', '\nPara three.\n');
await place('#doc p', 'Para four.', 'after');
await step('Ctrl+Alt+C makes a paragraph a code block', [['c', { ctrl: true, alt: true }]], '\nPara four.\n', `\n${fence}\nPara four.\n${fence}\n`);
await step('and again makes the code a paragraph', [['c', { ctrl: true, alt: true }]], `\n${fence}\nPara four.\n${fence}\n`, '\nPara four.\n');
// The toolbar's buttons and its block dropdown, and Visor's own undo and redo of a block change.
await place('#doc p', 'Para one.', 'after');
await clickAt('#etb [data-tb="quote"]');
want = want.replace('\nPara one.\n', '\n> Para one.\n');
check(await onDisk(want), "the toolbar's Quote button", diff(want));
const lit = await js(`document.querySelector('#etb [data-tb="quote"]').classList.contains('on')`);
check(lit, 'and the Quote button lights from the caret');
await key('z', { ctrl: true });
want = want.replace('\n> Para one.\n', '\nPara one.\n');
check(await onDisk(want), 'Ctrl+Z undoes a block change on disk', diff(want));
await key('y', { ctrl: true });
want = want.replace('\nPara one.\n', '\n> Para one.\n');
check(await onDisk(want), 'Ctrl+Y redoes it', diff(want));
await key('z', { ctrl: true });
want = want.replace('\n> Para one.\n', '\nPara one.\n');
await onDisk(want);
await place('#doc p', 'Para one.', 'after');
await clickAt('#tb-block');
await clickAt('#tb-block-menu [data-id="h3"]');
want = want.replace('\nPara one.\n', '\n### Para one.\n');
check(await onDisk(want), "the toolbar's block dropdown: Heading 3", diff(want));
const dd = await js(`document.querySelector('#tb-block .dd-v').textContent`);
check(dd === 'Heading 3', 'and the dropdown says Heading 3', dd);
await key('0', { ctrl: true, alt: true });
want = want.replace('\n### Para one.\n', '\nPara one.\n');
await onDisk(want);

// Inserts: a rule (keys), a table (toolbar; the caret in its first header cell), rows and the table taken out
// (the menu), and a code block, a quote, and a list from the menu.
await place('#doc p', 'Last para.', 'after');
await key('r', { ctrl: true, alt: true });
want = want.replace('Last para.\n', 'Last para.\n\n---\n');
check(await onDisk(want), 'Ctrl+Alt+R inserts a horizontal rule after the block', diff(want));
await place('#doc p', 'Para four.', 'after');
await clickAt('#etb [data-tb="table"]');
const T3 = '|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |';
want = want.replace('Para four.\n\n', `Para four.\n\n${T3}\n\n`);
check(await onDisk(want), "the toolbar's Table inserts a blank 3 by 3 with a header row", diff(want));
await type('T1');
await key('s', { ctrl: true });
want = want.replace(T3, T3.replace('|  |  |  |', '| T1 |  |  |'));
check(await onDisk(want), 'and the caret is in its first header cell', diff(want));
const firstTable = `document.querySelector('#doc table')`;
await rclick(`${firstTable}.tBodies[0].rows[0].cells[1]`);
const cellMenu = await menuIds();
check(['cut', 'paste', 'table', 'code', 'bullet', 'ordered', 'task', 'quote', 'rule', 'link', 'row-above', 'row-below', 'col-left', 'col-right', 'del-row', 'del-col', 'del-table'].every((id) => cellMenu.some((m) => m.startsWith(id))) && !cellMenu.includes('bold'),
  'the editing menu in a cell: the clipboard, the inserts, and the table group', cellMenu.join(' '));
await pick('del-row');
want = want.replace('| --- | --- | --- |\n|  |  |  |\n|  |  |  |', '| --- | --- | --- |\n|  |  |  |');
check(await onDisk(want), 'the menu: Delete row', diff(want));
await rclick(`${firstTable}.tBodies[0].rows[0].cells[0]`);
await pick('col-right');
want = want.replace('| T1 |  |  |\n| --- | --- | --- |\n|  |  |  |', '| T1 |  |  |  |\n| --- | --- | --- | --- |\n|  |  |  |  |');
check(await onDisk(want), 'the menu: Insert column right', diff(want));
await rclick(`${firstTable}.tBodies[0].rows[0].cells[0]`);
await pick('del-table');
want = want.replace('| T1 |  |  |  |\n| --- | --- | --- | --- |\n|  |  |  |  |\n\n', '');
check(await onDisk(want), 'the menu: Delete table', diff(want));
await rclick(el('#doc p', 'Para three.'));
await pick('code');
await type('x = 1');
await key('s', { ctrl: true });
want = want.replace('Para three.\n', `Para three.\n\n${fence}\nx = 1\n${fence}\n`);
check(await onDisk(want), 'the menu: Code block, with the caret inside it', diff(want));
await rclick(el('#doc p', 'Para one.'));
await pick('quote');
await type('Q1');
await key('s', { ctrl: true });
want = want.replace('Para one.\n', 'Para one.\n\n> Q1\n');
check(await onDisk(want), 'the menu: Quote (its placeholder selected, so typing replaces it)', diff(want));
await rclick(el('#doc p', 'Para two.'));
await pick('bullet');
await type('B1');
await key('s', { ctrl: true });
want = want.replace('Para two.\n', 'Para two.\n\n- B1\n');
check(await onDisk(want), 'the menu: Bulleted list', diff(want));

// Read mode's menu: Copy and Edit here (the caret where you clicked).
await key('Escape');
check(await waitFor(async () => !(await editing())) && disk() === want, 'Esc leaves edit mode with everything saved');
await rclick(el('#doc p', 'Last para.'));
const readIds = await menuIds();
check(readIds.join() === 'copy,edit', 'the read-mode menu: Copy and Edit here', readIds.join());
await pick('edit');
await waitFor(editing);
const caretIn = await js(`(() => { const n = getSelection().anchorNode; const e = n && (n.nodeType === 1 ? n : n.parentElement); return e?.closest('p')?.textContent ?? ''; })()`);
check((await editing()) && caretIn.includes('Last para.'), 'Edit here starts editing with the caret in the block clicked', caretIn);
await key('Escape');
await waitFor(async () => !(await editing()));
await place('#doc p', 'Para four', 'select');
await rclick(`getSelection().getRangeAt(0)`);
const selIds = await menuIds();
const sel = await copied(() => pick('copy'));
check(selIds.join() === 'copy,edit' && sel.text.trim() === 'Para four', 'with a selection, Copy copies just that', JSON.stringify(sel.text.trim()));

// The tab menu: close to the right, reopen, close to the left, close others, and Rename.
await relaunch(doc('t1.md'), doc('t2.md'), doc('t3.md'));
await waitFor(async () => (await names()).length === 4, 6000);
await rclick(tabEl('blk.md'));
const firstIds = await menuIds();
check(firstIds.includes('left:off') && firstIds.includes('right') && firstIds.includes('reopen:off'), 'the tab menu greys out what does not apply (nothing to the left of the first tab, nothing closed yet)', firstIds.join(' '));
await key('Escape');
await rclick(tabEl('t2.md'));
await pick('right');
check(await waitFor(async () => (await names()).join() === 'blk.md,t1.md,t2.md'), 'Close tabs to the right', (await names()).join());
await rclick(tabEl('t2.md'));
await pick('reopen');
check(await waitFor(async () => (await names()).join() === 'blk.md,t1.md,t2.md,t3.md'), 'Reopen closed tab', (await names()).join());
await rclick(tabEl('t2.md'));
await pick('left');
check(await waitFor(async () => (await names()).join() === 't2.md,t3.md'), 'Close tabs to the left', (await names()).join());
await rclick(tabEl('t3.md'));
await pick('others');
check(await waitFor(async () => (await names()).join() === 't3.md' && (await active()) === 't3.md'), 'Close other tabs', (await names()).join());
// Rename: the stem is selected, so typing replaces it and the extension stays.
await rclick(tabEl('t3.md'));
await pick('rename');
const box = await js(`(() => { const i = document.querySelector('#tabs .rn-in'); return i ? [i.value, i.selectionStart, i.selectionEnd, document.activeElement === i] : null; })()`);
check(JSON.stringify(box) === JSON.stringify(['t3.md', 0, 2, true]), 'Rename puts a box in the tab with the name selected up to its extension', JSON.stringify(box));
await type('renamed');
await key('Enter');
check(await waitFor(async () => existsSync(doc('renamed.md')) && !existsSync(doc('t3.md')) && (await names()).join() === 'renamed.md'), 'Enter renames the file on disk and the tab follows (the extension kept)', (await names()).join());
const title = uia('title', main.pid);
check(title.startsWith('Tab three'), 'the window still shows the file after the rename', title);
await rclick(tabEl('renamed.md'));
await pick('rename');
await type('t1');
await key('Enter');
await sleep(500);
const refused = { toast: await toastText(), box: await js(`!!document.querySelector('#tabs .rn-in')`), file: existsSync(doc('renamed.md')) };
await key('Escape');
await sleep(300);
check(/taken/.test(refused.toast) && refused.box && refused.file && (await names()).join() === 'renamed.md' && !(await js(`!!document.querySelector('#tabs .rn-in')`)), 'a name that is taken is refused (the box stays), and Esc leaves the name as it was', JSON.stringify(refused));
// Renaming the file being edited saves it first.
await key('e', { ctrl: true });
await waitFor(editing);
await place('#doc p', 'Some text', 'before');
await type('EDITED ');
await rclick(tabEl('renamed.md'));
await pick('rename');
await type('renamed2');
await key('Enter');
check(await waitFor(() => existsSync(doc('renamed2.md')) && !existsSync(doc('renamed.md')) && disk('renamed2.md').includes('EDITED Some text'), 6000), 'renaming the file being edited saves the edit first', existsSync(doc('renamed2.md')) ? JSON.stringify(disk('renamed2.md')) : 'no renamed2.md');

// The side panel's menu hides it; Ctrl+B brings it back.
const railW = () => js(`Math.round(document.querySelector('.rail').getBoundingClientRect().width)`);
await rclick(`document.querySelector('#pane-outline .rail-foot')`);
await pick('hide');
await sleep(400);
const hidden = await railW();
await key('b', { ctrl: true });
await sleep(400);
check(hidden === 0 && (await railW()) > 100, 'the side panel menu: Hide side panel (Ctrl+B shows it again)', `${hidden} then ${await railW()}`);

// Files: Rename on a row, Copy relative path, and the folder's Refresh.
await clickAt('#railseg button[data-pane="files"]');
await waitFor(() => js(`!!document.querySelector('#files .fl-item[data-path$="t1.md"]')`));
const row = (n) => `[...document.querySelectorAll('#files .fl-item')].find((r) => r.querySelector('.nm')?.textContent === ${JSON.stringify(n)})`;
await rclick(row('t1.md'));
const fileIds = await menuIds();
check(['open', 'tab', 'rename', 'copy-path', 'copy-rel', 'reveal'].every((id) => fileIds.includes(id)), 'the Files menu: Open, Open in new tab, Rename, Copy path, Copy relative path, Show in Explorer', fileIds.join(' '));
await pick('rename');
await type('from-files');
await key('Enter');
check(await waitFor(async () => existsSync(doc('from-files.md')) && !existsSync(doc('t1.md')) && (await js(`!!(${row('from-files.md')})`))), 'Files: Rename renames the file and the list shows the new name');
writeFileSync(doc('fresh.md'), '# Fresh\n');
await rclick(`document.querySelector('#fl-head .crumb')`);
const headIds = await menuIds();
await pick('refresh');
check(headIds.join() === 'reveal,pin,refresh,hide' && (await waitFor(() => js(`!!(${row('fresh.md')})`), 1500)), "Files' folder menu: Refresh shows a new file at once", headIds.join());
await rclick(row('fresh.md'));
const rel = (await copied(() => pick('copy-rel'))).text.trim();
check(rel === 'fresh.md', 'Copy relative path', rel);

// The Outline: Copy link to heading, and Edit heading.
await key('Escape');
if (await editing()) { await key('e', { ctrl: true }); await waitFor(async () => !(await editing())); }
await clickAt('#railseg button[data-pane="outline"]');
await rclick(`document.querySelector('#outline .ol-item')`);
const olIds = await menuIds();
const link = (await copied(() => pick('link'))).text.trim();
check(olIds.join() === 'go,copy,link,edit' && link === 'renamed2.md#tab-three', 'the Outline menu: Copy link to heading copies file.md#anchor', `${olIds.join()} / ${link}`);
await rclick(`document.querySelector('#outline .ol-item')`);
await pick('edit');
await waitFor(editing);
const inH = await js(`(() => { const n = getSelection().anchorNode; const e = n && (n.nodeType === 1 ? n : n.parentElement); return e?.closest('h1')?.textContent ?? ''; })()`);
check((await editing()) && inH.includes('Tab three'), 'Edit heading starts editing with the caret in that heading', inH);
await key('Escape');
check(await quit(main), 'Visor quits');
finish();
