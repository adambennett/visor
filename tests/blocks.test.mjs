// Tests for the block and table operations (ui-src/blocks.ts, compiled to ui/blocks.js by tsc): each one's edits
// applied to a body, compared with the Markdown it should make, and where its caret goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Src, shape, applyEdits } from '../ui/mdwrite.js';
import {
  setHeading, blockToItem, itemToBlock, relist, quoteOn, quoteOff, blockToCode, codeToBlocks, insertBlock,
  insertRow, deleteRow, insertCol, deleteCol, deleteTable, splitRow, joinRow, plainStart, tableSize,
} from '../ui/blocks.js';

const lines = (...l) => l.join('\n');
/** The range of the text `needle` (its first line to its last) in the body. */
function at(src, needle, from = 0) {
  const a = src.body.indexOf(needle, from);
  assert.ok(a >= 0, `no ${JSON.stringify(needle)} in the body`);
  return [a, a + needle.length];
}
const run = (src, op) => applyEdits(src.body, op.edits);
/** An item's shape, as the page asks for it (its range is its own lines). */
const item = (src, text, opts = {}) => shape(src, 'li', at(src, text), opts);

test('a paragraph becomes a heading, a heading another level, and back to a paragraph', () => {
  const src = new Src(lines('Intro.', '', 'Some text', 'on two lines.', '', '## Title ##', '', 'After.', ''));
  const p = shape(src, 'p', at(src, 'Some text\non two lines.'));
  const op = setHeading(src, p, 2, 3);
  assert.equal(run(src, op), lines('Intro.', '', '## Some text on two lines.', '', '## Title ##', '', 'After.', ''));
  assert.deepEqual(op.caret, { kind: 'text', at: p.outer[0], offset: 3 });
  const h = shape(src, 'h', at(src, '## Title ##'));
  assert.equal(run(src, setHeading(src, h, 4, 'end')), lines('Intro.', '', 'Some text', 'on two lines.', '', '#### Title ##', '', 'After.', ''));
  assert.equal(run(src, setHeading(src, h, 0, 0)), lines('Intro.', '', 'Some text', 'on two lines.', '', 'Title', '', 'After.', ''));
});

test('a heading that reads like a list or a quote stays a paragraph when it becomes one', () => {
  const src = new Src(lines('# 1. Intro', '', '## > not a quote', '', '### - dash', ''));
  assert.equal(run(src, setHeading(src, shape(src, 'h', at(src, '# 1. Intro')), 0, 0)).split('\n')[0], '1\\. Intro');
  assert.equal(run(src, setHeading(src, shape(src, 'h', at(src, '## > not a quote')), 0, 0)).split('\n')[2], '\\> not a quote');
  assert.equal(run(src, setHeading(src, shape(src, 'h', at(src, '### - dash')), 0, 0)).split('\n')[4], '\\- dash');
  assert.equal(plainStart('2) two'), '2\\) two');
  assert.equal(plainStart('plain'), 'plain');
});

test('a setext heading becomes an ATX one, and its text a paragraph', () => {
  const src = new Src(lines('Title here', '==========', '', 'Body.', ''));
  const h = shape(src, 'h', at(src, 'Title here\n=========='));
  assert.equal(run(src, setHeading(src, h, 3, 0)), lines('### Title here', '', 'Body.', ''));
  assert.equal(run(src, setHeading(src, h, 0, 0)), lines('Title here', '', 'Body.', ''));
});

test('a heading in a quote keeps its quote marks, and a paragraph ending in #s keeps them as text', () => {
  const src = new Src(lines('> Issue #', '', 'x', ''));
  const p = shape(src, 'p', at(src, 'Issue #'));
  assert.equal(run(src, setHeading(src, p, 2, 0)), lines('> ## Issue \\#', '', 'x', ''));
});

test('a paragraph becomes a one-item list, joining a tight list of the same kind beside it', () => {
  const src = new Src(lines('- one', '- two', '', 'Three', 'wraps.', '', 'After.', ''));
  const p = shape(src, 'p', at(src, 'Three\nwraps.'));
  const list = at(src, '- one\n- two');
  const prev = { range: list, tight: true, item: item(src, '- two').item };
  const op = blockToItem(src, p, 'bullet', prev, null, 2);
  assert.equal(run(src, op), lines('- one', '- two', '- Three', '  wraps.', '', 'After.', ''));
  assert.equal(op.caret.at, run(src, op).indexOf('- Three'));
  // Alone: its own list.
  assert.equal(run(src, blockToItem(src, p, 'ordered', null, null, 0)), lines('- one', '- two', '', '1. Three', '   wraps.', '', 'After.', ''));
  assert.equal(run(src, blockToItem(src, p, 'task', null, null, 0)), lines('- one', '- two', '', '- [ ] Three', '  wraps.', '', 'After.', ''));
});

test('a paragraph after a numbered list takes the next number, and one before a list joins it', () => {
  const src = new Src(lines('1. a', '2. b', '', 'c', '', '- x', '- y', ''));
  const p = shape(src, 'p', at(src, 'c'));
  const prev = { range: at(src, '1. a\n2. b'), tight: true, item: item(src, '2. b').item };
  assert.equal(run(src, blockToItem(src, p, 'ordered', prev, null, 0)), lines('1. a', '2. b', '3. c', '', '- x', '- y', ''));
  const next = { range: at(src, '- x\n- y'), tight: true, item: item(src, '- x').item };
  assert.equal(run(src, blockToItem(src, p, 'bullet', null, next, 0)), lines('1. a', '2. b', '', '- c', '- x', '- y', ''));
});

test('a list item becomes a paragraph: the list splits around it with blank lines', () => {
  const src = new Src(lines('- one', '- two', '- three', '', 'End.', ''));
  const items = ['- one', '- two', '- three'].map((t) => item(src, t));
  const list = { range: at(src, '- one\n- two\n- three'), items };
  const op = itemToBlock(src, list, 1, 0, 0);
  const out = run(src, op);
  assert.equal(out, lines('- one', '', 'two', '', '- three', '', 'End.', ''));
  assert.equal(op.caret.at, out.indexOf('two'));
  assert.equal(run(src, itemToBlock(src, list, 0, 2, 0)), lines('## one', '', '- two', '- three', '', 'End.', ''));
  assert.equal(run(src, itemToBlock(src, list, 2, 0, 0)), lines('- one', '- two', '', 'three', '', 'End.', ''));
});

test('a task item becomes a paragraph without its box', () => {
  const src = new Src(lines('- [ ] alpha', '- [x] beta', ''));
  const items = [item(src, '- [ ] alpha', { task: true }), item(src, '- [x] beta', { task: true })];
  const list = { range: at(src, '- [ ] alpha\n- [x] beta'), items };
  assert.equal(run(src, itemToBlock(src, list, 1, 0, 0)), lines('- [ ] alpha', '', 'beta', ''));
});

test('a whole list changes kind, and what is nested moves to the new text column', () => {
  const src = new Src(lines('- one', '  - nested', '- two', '  more text', ''));
  const items = [shape(src, 'li', at(src, '- one\n  - nested'), { nestedAt: src.body.indexOf('  - nested') + 2 }), item(src, '- two\n  more text')];
  const list = { range: at(src, '- one\n  - nested\n- two\n  more text'), items };
  const op = relist(src, list, 'ordered', 1, 0);
  assert.equal(run(src, op), lines('1. one', '   - nested', '2. two', '   more text', ''));
  assert.equal(op.caret.at, run(src, op).indexOf('2. two'));
  assert.equal(run(src, relist(src, list, 'task', 0, 0)), lines('- [ ] one', '  - nested', '- [ ] two', '  more text', ''));
  // Back from numbers: the text column moves left again.
  const src2 = new Src(lines('1. one', '   - nested', '2. two', ''));
  const items2 = [shape(src2, 'li', at(src2, '1. one\n   - nested'), { nestedAt: src2.body.indexOf('   - nested') + 3 }), item(src2, '2. two')];
  assert.equal(run(src2, relist(src2, { range: at(src2, '1. one\n   - nested\n2. two'), items: items2 }, 'bullet', 0, 0)), lines('- one', '  - nested', '- two', ''));
  // A task list keeps each box as it was when it becomes numbered, and loses them when it becomes bullets.
  const src3 = new Src(lines('* [x] done', '* [ ] open', ''));
  const items3 = [item(src3, '* [x] done', { task: true }), item(src3, '* [ ] open', { task: true })];
  const l3 = { range: at(src3, '* [x] done\n* [ ] open'), items: items3 };
  assert.equal(run(src3, relist(src3, l3, 'bullet', 0, 0)), lines('* done', '* open', ''));
  assert.equal(run(src3, relist(src3, l3, 'ordered', 0, 0)), lines('1. done', '2. open', ''));
});

test('a block goes into a quote, and a whole quote comes out', () => {
  const src = new Src(lines('Before.', '', 'Quote me', 'please.', '', 'After.', ''));
  const r = at(src, 'Quote me\nplease.');
  const op = quoteOn(src, r, r[0], 1);
  const out = run(src, op);
  assert.equal(out, lines('Before.', '', '> Quote me', '> please.', '', 'After.', ''));
  assert.equal(op.caret.at, out.indexOf('Quote me'));
  const src2 = new Src(out);
  const q = at(src2, '> Quote me\n> please.');
  const off = quoteOff(src2, q, q[0] + 2, 0);
  assert.equal(run(src2, off), src.body);
  assert.equal(off.caret.at, src.body.indexOf('Quote me'));
  // A code block's blank line gets a bare >.
  const src3 = new Src(lines('```', 'a', '', 'b', '```', ''));
  assert.equal(run(src3, quoteOn(src3, at(src3, '```\na\n\nb\n```'), 0, 0)), lines('> ```', '> a', '>', '> b', '> ```', ''));
});

test('a paragraph becomes a code block of its text, and code becomes paragraphs again', () => {
  const src = new Src(lines('Text with *stars*', 'and a line.', '', 'Next.', ''));
  const p = shape(src, 'p', at(src, 'Text with *stars*\nand a line.'));
  assert.equal(run(src, blockToCode(src, p, 'Text with stars\nand a line.', 0)), lines('```', 'Text with stars', 'and a line.', '```', '', 'Next.', ''));
  const src2 = new Src(lines('```js', 'a = *b*', '', '# not a heading', '```', '', 'Next.', ''));
  const code = shape(src2, 'code', at(src2, '```js\na = *b*\n\n# not a heading\n```'));
  assert.equal(run(src2, codeToBlocks(src2, code, 'a = *b*\n\n# not a heading', 0)), lines('a = \\*b\\*', '', '\\# not a heading', '', 'Next.', ''));
  // Empty: it goes.
  const src3 = new Src(lines('A.', '', '```', '```', '', 'B.', ''));
  assert.equal(run(src3, codeToBlocks(src3, shape(src3, 'code', at(src3, '```\n```')), '', 0)), lines('A.', '', 'B.', ''));
  // Code that holds a fence gets a longer one.
  const src4 = new Src(lines('x', ''));
  assert.equal(run(src4, blockToCode(src4, shape(src4, 'p', at(src4, 'x')), '```\nin\n```', 0)), lines('````', '```', 'in', '```', '````', ''));
});

test('new blocks go after a block with a blank line on each side, or at the end of the file', () => {
  const src = new Src(lines('First.', '', 'Second.', ''));
  const end = at(src, 'First.')[1];
  const op = insertBlock(src, end, 'table');
  const out = run(src, op);
  assert.equal(out, lines('First.', '', '|  |  |  |', '| --- | --- | --- |', '|  |  |  |', '|  |  |  |', '', 'Second.', ''));
  assert.deepEqual(op.caret, { kind: 'cell', table: out.indexOf('|  |'), row: 0, col: 0 });
  const tail = insertBlock(src, at(src, 'Second.')[1], 'code');
  assert.equal(run(src, tail), lines('First.', '', 'Second.', '', '```', '```', ''));
  assert.equal(tail.caret.at, run(src, tail).indexOf('```'));
  const noNl = new Src('Only.');
  assert.equal(run(noNl, insertBlock(noNl, 5, 'rule')), 'Only.\n\n---');
  const q = insertBlock(src, end, 'quote');
  assert.equal(run(src, q), lines('First.', '', '> Quote', '', 'Second.', ''));
  assert.equal(q.caret.at, run(src, q).indexOf('Quote'));
  // A heading with text right under it.
  const tight = new Src(lines('# Head', 'Text.', ''));
  assert.equal(run(tight, insertBlock(tight, at(tight, '# Head')[1], 'rule')), lines('# Head', '', '---', '', 'Text.', ''));
  // An empty file.
  assert.equal(run(new Src(''), insertBlock(new Src(''), null, 'bullet')), '- \n');
});

test('a new list beside a list of the same kind uses the other bullet, so the two stay apart', () => {
  const src = new Src(lines('- a', '- b', '', 'x', ''));
  const near = { before: item(src, '- b').item, beforeKind: 'bullet', after: null, afterKind: null };
  assert.equal(run(src, insertBlock(src, at(src, '- a\n- b')[1], 'bullet', near)), lines('- a', '- b', '', '* ', '', 'x', ''));
  assert.equal(run(src, insertBlock(src, at(src, '- a\n- b')[1], 'ordered', near)), lines('- a', '- b', '', '1. ', '', 'x', ''));
  assert.equal(run(src, insertBlock(src, at(src, '- a\n- b')[1], 'task', near)), lines('- a', '- b', '', '* [ ] ', '', 'x', ''));
});

const TABLE = lines('Before.', '', '| Name | Value |', '|:-----|------:|', '| a \\| b | `x` |', '| c | d |', '', 'After.', '');

test('table rows: one added below, above, and above the header (which then becomes a body row)', () => {
  const src = new Src(TABLE);
  const r = at(src, TABLE.slice(TABLE.indexOf('| Name'), TABLE.indexOf('\n\nAfter')));
  const below = insertRow(src, r, 1, true, 1);
  assert.equal(run(src, below), TABLE.replace('| `x` |\n', '| `x` |\n|  |  |\n'));
  assert.deepEqual(below.caret, { kind: 'cell', table: r[0], row: 2, col: 1 });
  assert.equal(run(src, insertRow(src, r, 0, true, 0)), TABLE.replace('------:|\n', '------:|\n|  |  |\n'));
  assert.equal(run(src, insertRow(src, r, 2, false, 0)), TABLE.replace('| c | d |', '|  |  |\n| c | d |'));
  const top = insertRow(src, r, 0, false, 0);
  assert.equal(run(src, top), TABLE.replace('| Name | Value |\n|:-----|------:|\n', '|  |  |\n|:-----|------:|\n| Name | Value |\n'));
  assert.equal(top.caret.row, 0);
});

test('table rows taken out: a body row, the header (the first row takes its place), and the last row', () => {
  const src = new Src(TABLE);
  const r = at(src, TABLE.slice(TABLE.indexOf('| Name'), TABLE.indexOf('\n\nAfter')));
  const op = deleteRow(src, r, 2, 1);
  assert.equal(run(src, op), TABLE.replace('\n| c | d |', ''));
  assert.deepEqual(op.caret, { kind: 'cell', table: r[0], row: 1, col: 1 });
  assert.equal(run(src, deleteRow(src, r, 0, 0)), TABLE.replace('| Name | Value |\n|:-----|------:|\n| a \\| b | `x` |', '| a \\| b | `x` |\n|:-----|------:|'));
  const one = new Src(lines('x', '', '| H |', '|---|', '', 'y', ''));
  assert.equal(run(one, deleteRow(one, at(one, '| H |\n|---|'), 0, 0)), lines('x', '', 'y', ''));
});

test('table columns: added left and right (with --- in the delimiter row), and taken out', () => {
  const src = new Src(TABLE);
  const r = at(src, TABLE.slice(TABLE.indexOf('| Name'), TABLE.indexOf('\n\nAfter')));
  const right = insertCol(src, r, 0, true, 1);
  assert.equal(run(src, right), TABLE.replace('| Name | Value |', '| Name |  | Value |').replace('|:-----|------:|', '|:-----| --- |------:|')
    .replace('| a \\| b | `x` |', '| a \\| b |  | `x` |').replace('| c | d |', '| c |  | d |'));
  assert.deepEqual(right.caret, { kind: 'cell', table: r[0], row: 1, col: 1 });
  assert.equal(run(src, insertCol(src, r, 0, false, 0)).split('\n')[2], '|  | Name | Value |');
  assert.equal(run(src, deleteCol(src, r, 0, 0)), TABLE.replace('| Name | Value |', '| Value |').replace('|:-----|------:|', '|------:|')
    .replace('| a \\| b | `x` |', '| `x` |').replace('| c | d |', '| d |'));
  const one = new Src(lines('| H |', '|---|', '| v |', ''));
  assert.equal(run(one, deleteCol(one, at(one, '| H |\n|---|\n| v |'), 0, 0)), '');
  assert.deepEqual(tableSize(src, r), { rows: 3, cols: 2 });
});

test('a table without outer pipes gets them only where an empty cell needs one', () => {
  const src = new Src(lines('a | b', '--|--', '1 | 2', ''));
  const r = at(src, 'a | b\n--|--\n1 | 2');
  assert.equal(run(src, insertCol(src, r, 1, true, 0)), lines('a | b|  |', '--|--| --- |', '1 | 2|  |', ''));
  assert.equal(run(src, insertRow(src, r, 1, true, 0)), lines('a | b', '--|--', '1 | 2', '|  |  |', ''));
});

test('a table in a quote keeps its quote marks on every line, new rows too', () => {
  const src = new Src(lines('> | A | B |', '> |---|---|', '> | 1 | 2 |', ''));
  const r = [src.body.indexOf('| A'), src.body.indexOf('2 |') + 3];
  assert.equal(run(src, insertRow(src, r, 1, true, 0)), lines('> | A | B |', '> |---|---|', '> | 1 | 2 |', '> |  |  |', ''));
  assert.equal(run(src, deleteCol(src, r, 1, 0)), lines('> | A |', '> |---|', '> | 1 |', ''));
  assert.equal(run(src, deleteTable(src, r)), '');
});

test('rows split at their pipes, an escaped one kept, and join back as they were', () => {
  for (const row of ['| a | b |', 'a | b', '|a|b|', '| a \\| b | c |', '| `x\\|y` |  |', '  | x |  ']) assert.equal(joinRow(splitRow(row)), row);
  assert.deepEqual(splitRow('| a \\| b | c |').cells, [' a \\| b ', ' c ']);
  assert.deepEqual(splitRow('a | b').cells, ['a ', ' b']);
});

test('a block that becomes a paragraph gets a blank line from a line of text right beside it', () => {
  const h = new Src(lines('Text.', '# Head', 'More.', ''));
  const hop = setHeading(h, shape(h, 'h', at(h, '# Head')), 0, 0);
  const hout = run(h, hop);
  assert.equal(hout, lines('Text.', '', 'Head', '', 'More.', ''));
  assert.equal(hop.caret.at, hout.indexOf('Head'));
  const l = new Src(lines('Para', '- one', '- two', ''));
  const list = { range: at(l, '- one\n- two'), items: [item(l, '- one'), item(l, '- two')] };
  const lop = itemToBlock(l, list, 0, 0, 0);
  const lout = run(l, lop);
  assert.equal(lout, lines('Para', '', 'one', '', '- two', ''));
  assert.equal(lop.caret.at, lout.indexOf('one'));
  const q = new Src(lines('Text', '> quoted', ''));
  const qop = quoteOff(q, at(q, '> quoted'), q.body.indexOf('quoted'), 0);
  const qout = run(q, qop);
  assert.equal(qout, lines('Text', '', 'quoted', ''));
  assert.equal(qop.caret.at, qout.indexOf('quoted'));
  const c = new Src(lines('a', '```', 'x', '```', 'b', ''));
  const cop = codeToBlocks(c, shape(c, 'code', at(c, '```\nx\n```')), 'x', 0);
  const cout = run(c, cop);
  assert.equal(cout, lines('a', '', 'x', '', 'b', ''));
  assert.equal(cop.caret.at, cout.indexOf('x'));
});

test('a table without outer pipes keeps them once one column is left', () => {
  const src = new Src(lines('a | b', '--|--', '1 | 2', ''));
  const r = at(src, 'a | b\n--|--\n1 | 2');
  assert.equal(run(src, deleteCol(src, r, 0, 0)), lines('| b|', '|--|', '| 2|', ''));
  assert.equal(run(src, deleteCol(src, r, 1, 0)), lines('|a |', '|--|', '|1 |', ''));
});

test('a body row that takes the header place gets as many cells as the delimiter row', () => {
  const short = new Src(lines('| A | B |', '|---|---|', '| 1 |', '| 2 | 3 |', ''));
  assert.equal(run(short, deleteRow(short, at(short, '| A | B |\n|---|---|\n| 1 |\n| 2 | 3 |'), 0, 0)), lines('| 1 |  |', '|---|---|', '| 2 | 3 |', ''));
  const long = new Src(lines('| A | B |', '|---|---|', '| 1 | 2 | 3 |', ''));
  assert.equal(run(long, deleteRow(long, at(long, '| A | B |\n|---|---|\n| 1 | 2 | 3 |'), 0, 0)), lines('| 1 | 2 |', '|---|---|', ''));
});
