// Spell check in the page (ui-src/spell.ts), driven in headless Chrome through scripts/preview.mjs and drive.mjs on
// tests/fixtures/spelling.md: which words are marked (code, links, paths, keys, capitals, and names are not), that
// marking never changes the page or the saved Markdown, and the right-click menu, Add, Ignore, F7, and Ctrl+Alt+S.
// Run by npm test, after tsc.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'spelling.md');

// The whole scenario runs in the page, as one step, and hands back what it saw.
const scenario = async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const spell = await import('./spell.js');
  const edit = await import('./edit.js');
  const doc = document.getElementById('doc');
  const key = (init, el = document) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const marked = () => [...(CSS.highlights.get('spell') ?? [])].map((r) => r.toString());
  const body = () => Object.values(bodies)[0];
  const out = {};
  for (let i = 0; i < 40 && !edit.editing(); i++) await sleep(100);
  await sleep(700);
  out.editing = edit.editing();
  out.marked = marked();
  out.badge = document.querySelector('#tb-spell .n').textContent;
  // Marking changes nothing: the page's HTML with the marks is the HTML without them, and a save writes nothing.
  const withMarks = doc.innerHTML;
  const before = body();
  let saves = 0;
  const realSave = window.__TAURI__.core.invoke;
  window.__TAURI__.core.invoke = (cmd, a) => { if (cmd === 'save_edit') saves++; return realSave(cmd, a); };
  key({ key: 's', code: 'KeyS', ctrlKey: true }, doc);
  await sleep(300);
  out.savesWithMarks = saves;
  out.bodyUnchanged = body() === before;
  key({ key: 's', code: 'KeyS', ctrlKey: true, altKey: true });
  await sleep(500);
  out.offMarked = marked();
  out.offClass = document.getElementById('tb-spell').classList.contains('off');
  out.sameHtml = doc.innerHTML === withMarks;
  key({ key: 's', code: 'KeyS', ctrlKey: true, altKey: true });
  await sleep(500);
  out.backOn = marked().length;
  // F7 selects the next marked word (so typing replaces it); Shift+F7 goes back.
  getSelection().collapse(doc.querySelector('h1').firstChild, 0);
  key({ key: 'F7' });
  out.f7 = getSelection().toString();
  key({ key: 'F7' });
  out.f7Again = getSelection().toString();
  key({ key: 'F7', shiftKey: true });
  out.f7Back = getSelection().toString();
  // The right-click menu on a word: suggestions first, the best one bold, then Add and Ignore.
  const rightClick = async (word) => {
    const r = [...CSS.highlights.get('spell')].find((x) => x.toString() === word);
    r.startContainer.parentElement.scrollIntoView({ block: 'center' });
    await sleep(100);
    const b = r.getBoundingClientRect();
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    document.elementFromPoint(x, y).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
    await sleep(300);
    return [...document.querySelectorAll('#ctx-menu .vm-item')].map((b) => b.querySelector('.vm-l').textContent);
  };
  const pick = async (label) => {
    [...document.querySelectorAll('#ctx-menu .vm-item')].find((b) => b.querySelector('.vm-l').textContent === label).click();
    await sleep(600);
  };
  out.menu = await rightClick('recieve');
  out.boldFirst = getComputedStyle(document.querySelector('#ctx-menu .vm-item[data-id="sp:0"] .vm-l')).fontWeight;
  await pick('receive');
  out.afterPick = marked();
  key({ key: 's', code: 'KeyS', ctrlKey: true }, doc);
  await sleep(500);
  out.bodyAfterPick = body();
  out.bodyBefore = before;
  await rightClick('adress');
  await pick('Add "adress" to your dictionary');
  out.afterAdd = marked();
  await rightClick('untill');
  await pick('Ignore it in this file');
  out.afterIgnore = marked();
  out.badgeAfter = document.querySelector('#tb-spell .n').textContent;
  return out;
};

execFileSync(process.execPath, [join(ROOT, 'scripts', 'preview.mjs'), FIXTURE, 'edit'], { cwd: ROOT, stdio: 'ignore' });
const log = execFileSync(process.execPath, [join(ROOT, 'scripts', 'drive.mjs'), '-', `js:(${scenario.toString()})()`, '0'], { cwd: ROOT, encoding: 'utf8' });
const line = log.split('\n').find((l) => l.startsWith('js: '));
const r = JSON.parse(line.slice(4));
if (typeof r === 'string') throw new Error(r);

assert.ok(r.editing, 'the preview is editing');
assert.deepEqual(r.marked, ['untill', 'adress', 'recieve', 'seperately', 'definately'], 'only the prose misspellings are marked');
assert.equal(r.badge, '5');
assert.equal(r.savesWithMarks, 0, 'a save with marks on the page writes nothing');
assert.ok(r.bodyUnchanged, 'the Markdown is untouched');
assert.deepEqual(r.offMarked, [], 'Ctrl+Alt+S turns the marks off');
assert.ok(r.offClass, 'the button dims');
assert.ok(r.sameHtml, 'the page is the same element for element with and without the marks');
assert.equal(r.backOn, 5, 'and on again');
assert.deepEqual([r.f7, r.f7Again, r.f7Back], ['untill', 'adress', 'untill'], 'F7 and Shift+F7 select the next and previous');
assert.equal(r.menu[0], 'receive', 'the likeliest suggestion first');
assert.ok(r.menu.includes('Add "recieve" to your dictionary') && r.menu.includes('Ignore it in this file') && r.menu.includes('Paste'));
assert.ok(Number(r.boldFirst) >= 700, 'the first suggestion is bold');
assert.deepEqual(r.afterPick, ['untill', 'adress', 'seperately', 'definately'], 'a picked suggestion clears its mark');
assert.equal(r.bodyAfterPick, r.bodyBefore.replace('to recieve the list', 'to receive the list'), 'the save changes that word and nothing else');
assert.deepEqual(r.afterAdd, ['untill', 'seperately', 'definately'], 'Add takes the word out');
assert.deepEqual(r.afterIgnore, ['seperately', 'definately'], 'Ignore takes it out in this file');
assert.equal(r.badgeAfter, '2');
console.log('spell check in the page: marks, menus, keys, and saves as expected');
