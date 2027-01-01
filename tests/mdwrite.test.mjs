// Tests for inline editing's Markdown writer (ui-src/mdwrite.ts, compiled to ui/mdwrite.js by tsc). The page's DOM is
// stood in for by a small parser of comrak's own HTML.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Src, shape, sourceOf, inlineMd, unitMd, keepSpelling, reprefix, codeBlock, itemLines, blockLines, insertAfter,
  insertBefore, deleteLines, applyEdits, mapIndex, toPositions, overlaps, usualMarkers, itemInline,
} from '../ui/mdwrite.js';

// ---- A tiny HTML parser for comrak's well-formed output: elements with attributes, text with entities decoded.
const VOID = new Set(['br', 'img', 'input', 'hr']);
const decode = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]);
function el(name, attrs = {}, children = []) {
  const node = { nodeType: 1, nodeName: name.toUpperCase(), nodeValue: null, childNodes: [], attrs, getAttribute: (n) => (n in attrs ? attrs[n] : null) };
  for (const c of children) node.childNodes.push(typeof c === 'string' ? txt(c) : c);
  return node;
}
const txt = (v) => ({ nodeType: 3, nodeName: '#text', nodeValue: v, childNodes: [] });
function parse(html) {
  const root = el('root');
  const stack = [root];
  const re = /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
  for (let m; (m = re.exec(html));) {
    const top = stack[stack.length - 1];
    if (m[4] !== undefined) { top.childNodes.push(txt(decode(m[4]))); continue; }
    if (m[1]) { stack.pop(); continue; }
    const attrs = {};
    for (const a of m[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = decode(a[2] ?? '');
    const node = el(m[2], attrs);
    top.childNodes.push(node);
    if (!VOID.has(m[2].toLowerCase()) && !m[3].endsWith('/')) stack.push(node);
  }
  return root;
}
const find = (n, pred) => {
  if (pred(n)) return n;
  for (const c of n.childNodes) { const f = find(c, pred); if (f) return f; }
  return null;
};
const byPos = (root, sp, tag) => find(root, (n) => n.attrs?.['data-sourcepos'] === sp && (!tag || n.nodeName === tag));

// The file the render below came from (comrak's real output for it, trimmed to what the tests use).
const BODY = [
  '# Title é here',
  '',
  'Para with **bold** and *em* and __b2__ and `code` and [link](x.md "t") and https://example.com and ![alt](img/a.png).',
  'Second line of para, ü, with a\\',
  'hard break.',
  '',
  '- item one',
  '- item **two**',
  '  continued',
  '  - nested a',
  '- [ ] task open',
  '',
  '| A | B |',
  '|---|:-:|',
  '| one | **two** |',
  '',
  '  - ```rust title',
  '    fn main() {}',
  '    ```',
  '',
].join('\n');
const HTML = `<h1 id="title-é-here" data-sourcepos="1:1-1:15">Title é here<a href="#title-é-here" class="anchor"></a></h1>
<p data-sourcepos="3:1-5:11">Para with <strong data-sourcepos="3:11-3:18">bold</strong> and <em data-sourcepos="3:24-3:27">em</em> and <strong data-sourcepos="3:33-3:38">b2</strong> and <code data-sourcepos="3:44-3:49">code</code> and <a data-sourcepos="3:55-3:70" href="x.md" title="t">link</a> and <a data-sourcepos="3:76-3:94" href="https://example.com">https://example.com</a> and <img data-sourcepos="3:100-3:116" src="http://vfile.localhost/C%3A%5Cimg%5Ca.png" alt="alt">.
Second line of para, ü, with a<br data-sourcepos="4:32-4:33">
hard break.</p>
<ul data-sourcepos="7:1-11:15">
<li data-sourcepos="7:1-7:10">item one</li>
<li data-sourcepos="8:1-10:12">item <strong data-sourcepos="8:8-8:14">two</strong>
continued
<ul data-sourcepos="10:3-10:12">
<li data-sourcepos="10:3-10:12">nested a</li>
</ul>
</li>
<li class="task-list-item task" data-sourcepos="11:1-11:15"><span class="box"></span><div class="tx"> task open</div></li>
</ul>
<table data-sourcepos="13:1-15:17"><tbody><tr data-sourcepos="15:1-15:17"><td data-sourcepos="15:2-15:6">one</td><td data-sourcepos="15:8-15:16" align="center"><strong data-sourcepos="15:9-15:15">two</strong></td></tr></tbody></table>`;

const src = new Src(BODY);
const doc = parse(HTML);
// Unchanged inline elements are written as the file has them.
const verbatim = (n) => {
  const r = src.range(n.attrs?.['data-sourcepos']);
  return r && n.nodeName !== 'P' ? src.body.slice(r[0], r[1]).replace(/\n[ \t>]*/g, '\n') : null;
};
const O = { strong: '**', em: '*', verbatim };

test('positions: byte columns, lines, and data-sourcepos ranges', () => {
  // "é" takes two bytes: "here" starts at byte column 12.
  assert.equal(src.index(1, 12), BODY.indexOf('here'));
  assert.equal(src.index(1, 10), BODY.indexOf('é'), 'the second byte of é is é');
  assert.deepEqual(src.pos(BODY.indexOf('here')), { line: 1, col: 12 });
  assert.deepEqual(src.range('1:1-1:15'), [0, 14]);
  assert.equal(src.lineOf(BODY.indexOf('item one')), 7);
  assert.equal(src.sourcepos(...src.range('3:1-5:11')), '3:1-5:11');
  assert.equal(src.realLines, 19);
  assert.equal(new Src('a\r\nb').body, 'a\nb', 'CRLF is read as LF (the app writes the file\'s own endings back)');
});

test('a paragraph reads back as the file has it, and only an edit changes it', () => {
  const p = byPos(doc, '3:1-5:11');
  const sh = shape(src, 'p', src.range('3:1-5:11'));
  const md0 = unitMd('p', p, O);
  assert.equal(md0, sourceOf(src, sh), 'unchanged: the same Markdown, soft wrap and hard break kept');
  // Type a word into the last line, as the editor would.
  const last = p.childNodes[p.childNodes.length - 1];
  last.nodeValue = '\nhard break, edited.';
  const md1 = unitMd('p', p, O);
  const text = reprefix(keepSpelling(sourceOf(src, sh), md0, md1), sh.cont);
  const out = applyEdits(src.body, [{ a: sh.inner[0], b: sh.inner[1], text }]);
  assert.equal(out, BODY.replace('hard break.', 'hard break, edited.'));
});

test('bold made with the editor\'s <b>, kept markers, and escaping', () => {
  const para = parse('<p data-sourcepos="1:1-1:20">a <b>new</b> word_with_under and 5 * 3 [x] &lt;div&gt; &amp;amp; ~ _x_</p>').childNodes[0];
  assert.equal(inlineMd(para.childNodes, { strong: '**', em: '*' }), 'a **new** word_with_under and 5 \\* 3 \\[x\\] \\<div> \\&amp; \\~ \\_x\\_');
  // Spaces inside bold move outside it; an empty bold goes; bold inside bold is not doubled.
  const sp = parse('<p>x<strong> lead</strong>y <strong></strong><strong>a <b>b</b></strong></p>').childNodes[0];
  assert.equal(inlineMd(sp.childNodes, { strong: '**', em: '*' }), 'x **lead**y **a b**');
  // An element that keeps its source markers even when its text changed.
  const u = parse('<p>see <strong data-sourcepos="1:5-1:12">b2 more</strong>.</p>').childNodes[0];
  assert.equal(inlineMd(u.childNodes, { strong: '**', em: '*', original: () => '__b2__' }), 'see __b2 more__.');
  // Inside a word, underscores do not mark emphasis: asterisks are used there.
  const w = parse('<p>ab<em>cd</em></p>').childNodes[0];
  assert.equal(inlineMd(w.childNodes, { strong: '__', em: '_' }), 'ab*cd*');
});

test('line starts that would make a new block are escaped', () => {
  const p = parse('<p>1. not a list\n- nor this\n# nor this\n&gt; nor a quote\n===</p>').childNodes[0];
  assert.equal(inlineMd(p.childNodes, O), '1\\. not a list\n\\- nor this\n\\# nor this\n\\> nor a quote\n\\===');
  // A heading's trailing #s are text, not its closing marks.
  assert.equal(unitMd('h', parse('<h2>C #</h2>').childNodes[0], O), 'C \\#');
});

test('code spans, links, images, line breaks, raw tags, and spaces the editor makes', () => {
  const p = parse('<p><code>a `b` c</code> <a href="https://e.com/x y">site</a> <a href="https://e.com">https://e.com</a>, <a href="https://e.com/a">see</a><br>next <kbd>Ctrl</kbd>\u00a0x <span style="font-weight: 700">plain</span></p>').childNodes[0];
  assert.equal(inlineMd(p.childNodes, O), '``a `b` c`` [site](<https://e.com/x y>) https://e.com, [see](https://e.com/a)\\\nnext <kbd>Ctrl</kbd> x plain');
  const img = parse('<p><img src="http://vfile.localhost/C%3A%5Cdocs%5Ca%20b.png" alt="A [b]"></p>').childNodes[0];
  assert.equal(inlineMd(img.childNodes, O), '![A \\[b\\]](<C:\\docs\\a b.png>)');
  // The page moves a link's title into data-md-title (no native tip); it is written back as the title, and a
  // web link's tip (data-tip, its address) is not a title.
  const titled = parse('<p><a href="x.md" data-md-title="Say &quot;hi&quot;" data-tip="Say &quot;hi&quot;">x</a> <a href="https://e.com" data-tip="https://e.com" class="ext">https://e.com</a></p>').childNodes[0];
  assert.equal(inlineMd(titled.childNodes, O), '[x](x.md "Say \\"hi\\"") https://e.com');
  // A trailing <br> the editor leaves in a block is not a hard break.
  assert.equal(inlineMd(parse('<p>end<br></p>').childNodes[0].childNodes, O), 'end');
  // Visor's decoration is never written.
  assert.equal(unitMd('h', byPos(doc, '1:1-1:15'), O), 'Title é here');
});

test('list items: their own text, the marker kept, a task box left alone', () => {
  const li = byPos(doc, '8:1-10:12');
  const nested = byPos(doc, '10:3-10:12', 'LI');
  const sh = shape(src, 'li', src.range('8:1-10:12'), { nestedAt: src.range('10:3-10:12')[0] });
  assert.equal(src.body.slice(...sh.inner), 'item **two**\n  continued');
  assert.equal(sh.cont, '  ');
  assert.equal(itemInline(li).length, 3, 'the text, the bold, the text: not the nested list');
  assert.equal(unitMd('li', li, O), 'item **two**\ncontinued');
  assert.equal(unitMd('li', nested, O), 'nested a');
  const task = byPos(doc, '11:1-11:15');
  const tsh = shape(src, 'li', src.range('11:1-11:15'), { task: true });
  assert.equal(src.body.slice(...tsh.inner), 'task open');
  assert.equal(src.body[tsh.item.box], ' ', 'the box\'s mark');
  assert.equal(unitMd('li', task, O), 'task open');
  assert.deepEqual(shape(src, 'li', src.range('7:1-7:10')).item, { indent: '', marker: '-', space: ' ', num: null, delim: '', box: null });
});

test('headings: ATX with closing marks and setext keep their marks', () => {
  const s = new Src('## Title ##\n\nSetext\nline two\n---\n');
  const h = shape(s, 'h', [0, 11]);
  assert.equal(s.body.slice(...h.inner), 'Title');
  const st = shape(s, 'h', s.range('3:1-5:3'));
  assert.equal(s.body.slice(...st.inner), 'Setext\nline two');
});

test('table cells: the text between the pipes, padding kept', () => {
  const sh = shape(src, 'cell', src.range('15:2-15:6'));
  assert.equal(src.body.slice(...sh.inner), 'one');
  const td = byPos(doc, '15:2-15:6');
  td.childNodes[0].nodeValue = 'one | two';
  assert.equal(unitMd('cell', td, O), 'one \\| two');
  const out = applyEdits(src.body, [{ a: sh.inner[0], b: sh.inner[1], text: unitMd('cell', td, O) }]);
  assert.equal(out.split('\n')[14], '| one \\| two | **two** |');
  // An empty cell takes the text after one space.
  const e = new Src('| a |   |');
  assert.deepEqual(shape(e, 'cell', [5, 8]).inner, [6, 6]);
});

test('code blocks: fences as they were, in a list item, and a fence inside the code', () => {
  const r = src.range('17:5-19:7');
  const sh = shape(src, 'code', r);
  assert.equal(sh.fence.open, '```rust title');
  assert.equal(sh.fence.close, '```');
  assert.equal(sh.cont, '    ');
  const out = applyEdits(src.body, [{ a: sh.inner[0], b: sh.inner[1], text: codeBlock(sh, 'fn main() {}\n\n// two') }]);
  assert.ok(out.endsWith('  - ```rust title\n    fn main() {}\n\n    // two\n    ```\n'), out);
  assert.equal(codeBlock(sh, 'x\n```\ny'), '````rust title\n    x\n    ```\n    y\n    ````');
  // A fence the file never closed gets one.
  const u = new Src('```\nopen');
  assert.equal(codeBlock(shape(u, 'code', [0, 8]), 'open'), '```\nopen\n```');
  // The code's text: line breaks the editor made, the highlighter's last newline dropped.
  const pre = parse('<pre><code><span>a</span><br>b<div>c</div></code></pre>').childNodes[0];
  assert.equal(unitMd('code', pre, O), 'a\nb\nc');
  assert.equal(unitMd('code', parse('<pre><code><span>x\n</span><span>y\n</span></code></pre>').childNodes[0], O), 'x\ny');
});

test('new items, new paragraphs, and removed blocks', () => {
  const it = shape(src, 'li', src.range('7:1-7:10')).item;
  assert.deepEqual(itemLines(it, 1, 'new one', null), ['- new one']);
  assert.deepEqual(itemLines({ indent: '> ', marker: '1.', space: ' ', num: 1, delim: '.', box: null }, 2, 'a\nb', false), ['> 3. [ ] a', '>    b']);
  // An item after "- item one": on the next line, nothing else moves.
  const e = insertAfter(src, src.range('7:1-7:10')[1], ['- new one'], false, '');
  assert.equal(applyEdits(src.body, [e]).split('\n').slice(6, 9).join('|'), '- item one|- new one|- item **two**');
  // A paragraph after the heading: a blank line before it and after it.
  const s = new Src('# H\nText\n');
  assert.equal(applyEdits(s.body, [insertAfter(s, 3, blockLines('New', ''), true, '')]), '# H\n\nNew\n\nText\n');
  // At the end of a file without a final newline, and in a quote.
  const q = new Src('> one');
  assert.equal(applyEdits(q.body, [insertAfter(q, 5, blockLines('two', '> '), true, '> ')]), '> one\n>\n> two');
  // Before a block that starts its line.
  const b = new Src('> first');
  assert.equal(applyEdits(b.body, [insertBefore(b, 2, blockLines('zero', '> '), true, '> ')]), '> zero\n>\n> first');
  assert.equal(insertBefore(new Src('1. text'), 3, ['x'], true, '   '), null, 'not after a list marker');
  // A paragraph removed with one of the blank lines around it, in the middle and at the end.
  const d = new Src('A\n\nB\n\nC\n');
  assert.equal(applyEdits(d.body, [deleteLines(d, [3, 4])]), 'A\n\nC\n');
  assert.equal(applyEdits(d.body, [deleteLines(d, [6, 7])]), 'A\n\nB\n');
  const li = new Src('- a\n- b\n- c\n');
  assert.equal(applyEdits(li.body, [deleteLines(li, [4, 7])]), '- a\n- c\n');
});

test('edits: applied in order, positions followed through them, and turned into line and byte column', () => {
  const body = 'one two three';
  const edits = [{ a: 4, b: 7, text: 'TWO!' }, { a: 0, b: 0, text: '> ' }];
  assert.equal(applyEdits(body, edits), '> one TWO! three');
  assert.equal(mapIndex(edits, 8), 11, 'after both');
  assert.equal(mapIndex(edits, 4), 6, 'a start at a replaced range stays at its start');
  assert.equal(mapIndex(edits, 7, true), 10, 'an end at a replaced range moves to its end');
  assert.equal(mapIndex(edits, 0), 2, 'a start where text was inserted goes after it');
  assert.equal(mapIndex(edits, 0, true), 0, 'an end there stays before it');
  assert.ok(overlaps([{ a: 0, b: 5, text: '' }, { a: 3, b: 6, text: '' }]));
  assert.ok(!overlaps([{ a: 3, b: 3, text: 'x' }, { a: 3, b: 6, text: '' }]));
  const s = new Src('Café ok\nx');
  assert.deepEqual(toPositions(s, [{ a: 5, b: 7, text: 'fine' }]), [{ from: { line: 1, col: 7 }, to: { line: 1, col: 9 }, text: 'fine' }]);
  assert.deepEqual(toPositions(s, [{ a: 9, b: 9, text: '\ny' }])[0].from, { line: 2, col: 2 });
});

test('keepSpelling keeps the file\'s own spelling around an edit', () => {
  // The file escapes an underscore the page would not, and spells bold with __.
  const srcText = 'a\\_b and __bold__ end';
  const md0 = 'a_b and **bold** end';
  assert.equal(keepSpelling(srcText, md0, 'a_b and **bold** end, more'), 'a\\_b and __bold__ end, more');
  // When the change touches the differing part, the page's Markdown is used.
  assert.equal(keepSpelling(srcText, md0, 'a_c and **bold** end'), 'a_c and **bold** end');
  assert.equal(keepSpelling('same', 'same', 'same'), 'same');
});

test('the file\'s usual markers for new bold and italic', () => {
  assert.deepEqual(usualMarkers('**a** and *b*'), { strong: '**', em: '*' });
  assert.deepEqual(usualMarkers('__a__ __c__ and _b_ _d_'), { strong: '__', em: '_' });
  assert.deepEqual(usualMarkers('snake_case_name and file_name'), { strong: '**', em: '*' });
});

test('underscore emphasis that a letter now touches is written with asterisks, and code in a cell escapes |', () => {
  // _foo_ then " bar" with the space taken out: the file's _foo_ would stop being emphasis.
  const em = parse('<p><em>foo</em>bar and <em>x</em> y</p>').childNodes[0];
  const kept = (n) => (n.nodeName === 'EM' ? `_${n.childNodes[0].nodeValue}_` : null);
  assert.equal(inlineMd(em.childNodes, { strong: '**', em: '_', verbatim: kept }), '*foo*bar and _x_ y');
  // New emphasis before a letter takes asterisks too.
  assert.equal(inlineMd(parse('<p><em>ab</em>cd</p>').childNodes[0].childNodes, { strong: '__', em: '_' }), '*ab*cd');
  const td = parse('<td><code>a | b</code></td>').childNodes[0];
  assert.equal(unitMd('cell', td, O), '`a \\| b`');
  assert.equal(inlineMd(parse('<p><code>a | b</code></p>').childNodes[0].childNodes, O), '`a | b`', 'outside a cell it stays');
});
