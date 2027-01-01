// Tests for spell check's word rules (ui-src/spellwords.ts, compiled to ui/spellwords.js by tsc): which words of a
// block's text are asked about, and where they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordsOf, skipPiece, skipWord, startsSentence } from '../ui/spellwords.js';

const words = (text) => wordsOf(text).map((w) => w.text);

test('prose words are asked about, with their places in the text', () => {
  const text = 'The gardener keeps watering untill the tap is off.';
  assert.deepEqual(words(text), ['The', 'gardener', 'keeps', 'watering', 'untill', 'the', 'tap', 'is', 'off']);
  const w = wordsOf(text).find((x) => x.text === 'untill');
  assert.equal(text.slice(w.start, w.end), 'untill');
});

test('apostrophes stay inside a word, and quotes and brackets come off', () => {
  assert.deepEqual(words("each gardener's settings (don't) \u201cquoted\u201d 'single'"), ['each', "gardener's", 'settings', "don't", 'quoted', 'single']);
  assert.deepEqual(words('gardener\u2019s'), ['gardener\u2019s']);
});

test('links, paths, and file names are skipped whole', () => {
  for (const piece of ['https://example.com/recieve', 'www.recieve.com', 'C:\\Users\\adress\\notes.md', 'docs/recieve.md', './recieve',
    'recieve.md', 'config.v2.enabled', 'someone@example.com', '%LOCALAPPDATA%\\Visor', '$HOME', 'key=valuez', '--dry-run', '-v', '#recieve']) {
    assert.ok(skipPiece(piece), piece);
    assert.deepEqual(words(`See ${piece} here`), ['See', 'here'], piece);
  }
  // Words joined by a slash are still words.
  assert.equal(skipPiece('and/or'), null);
  assert.deepEqual(words('check and/or fix'), ['check', 'and', 'or', 'fix']);
});

test('codes and words with digits are skipped', () => {
  assert.equal(skipPiece('UTF-8'), 'code');
  assert.equal(skipPiece('ISO-8601'), 'code');
  assert.deepEqual(words('Fixed in ABC-1234 and v2beta on x64 with 3rd'), ['Fixed', 'in', 'and', 'on', 'with']);
});

test('capitals, camelCase, and snake_case are skipped', () => {
  assert.equal(skipWord('a NASA b', 2, 'NASA'), 'capitals');
  assert.equal(skipWord('a JSONX b', 2, 'JSONX'), 'capitals');
  assert.equal(skipWord('a camelCaseWordz b', 2, 'camelCaseWordz'), 'camel');
  assert.equal(skipWord('a YouTube b', 2, 'YouTube'), 'camel');
  assert.equal(skipWord('an iPhone', 3, 'iPhone'), 'camel');
  assert.equal(skipWord('a snake_case b', 2, 'snake_case'), 'digit');
  assert.deepEqual(words('Use NASA and camelCaseWordz or snake_case_wordz here'), ['Use', 'and', 'or', 'here']);
});

test('a capitalized word is a name inside a sentence, and checked at its start', () => {
  assert.deepEqual(words('Ask Zephyrixz about it. Teh next one: Thier answer, and Norway too'), ['Ask', 'about', 'it', 'Teh', 'next', 'one', 'Thier', 'answer', 'and', 'too']);
  assert.ok(startsSentence('Hello', 0));
  assert.ok(startsSentence('Done. "Next', 7));
  assert.ok(!startsSentence('the Name', 4));
  // A soft line break inside a paragraph is only space.
  assert.deepEqual(words('the name\nZephyrixz in a sentence'), ['the', 'name', 'in', 'sentence']);
});

test('one-letter words and an empty text give nothing', () => {
  assert.deepEqual(words('a I x'), []);
  assert.deepEqual(words(''), []);
  assert.deepEqual(words('   \n  '), []);
});
